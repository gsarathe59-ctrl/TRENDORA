"""Trendora Flask API and SQLite-backed checkout."""
import json
import os
import re
import secrets
import sqlite3
import tempfile
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from flask import Flask, jsonify, request, send_from_directory

BASE = Path(__file__).resolve().parent
DB = Path(os.environ.get("TRENDORA_DB", str(BASE / "orders.sqlite3")))
PRODUCTS_FILE = BASE / "products.json"
SIZES = {"S", "M", "L", "XL", "XXL"}
COLORS = {"Black", "White", "Beige", "Blue", "Pink"}
ORDER_STATUSES = {"PAYMENT_PENDING", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED"}
PAYMENT_STATUSES = {"pending", "verified", "failed"}
PRODUCT_LOCK = threading.Lock()

app = Flask(__name__, static_folder="public", static_url_path="")
app.config["MAX_CONTENT_LENGTH"] = 64 * 1024


@contextmanager
def connect():
    db = sqlite3.connect(DB)
    db.row_factory = sqlite3.Row
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def init_db():
    with connect() as db:
        db.execute(
            """CREATE TABLE IF NOT EXISTS orders (
                id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                customer_json TEXT NOT NULL,
                items_json TEXT NOT NULL,
                total INTEGER NOT NULL,
                payment_status TEXT NOT NULL DEFAULT 'pending',
                order_status TEXT NOT NULL DEFAULT 'PAYMENT_PENDING'
            )"""
        )
        columns = {row["name"] for row in db.execute("PRAGMA table_info(orders)")}
        if "order_status" not in columns:
            db.execute(
                "ALTER TABLE orders ADD COLUMN order_status TEXT NOT NULL DEFAULT 'PAYMENT_PENDING'"
            )


def read_products():
    with PRODUCTS_FILE.open(encoding="utf-8") as catalog:
        products = json.load(catalog)
    if not isinstance(products, list):
        raise ValueError("Product catalog must be a list")
    return products


def save_products(products):
    with PRODUCT_LOCK:
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", dir=BASE, delete=False
        ) as temporary:
            json.dump(products, temporary, ensure_ascii=False, indent=2)
            temporary.write("\n")
            temp_name = temporary.name
        os.replace(temp_name, PRODUCTS_FILE)


def authorized():
    expected = os.environ.get("TRENDORA_ADMIN_TOKEN", "")
    supplied = request.headers.get("X-Admin-Token", "")
    return bool(expected) and secrets.compare_digest(supplied, expected)


def admin_required():
    if authorized():
        return None
    return jsonify(error="Admin authentication required"), 401


def product_error(product):
    if not isinstance(product, dict):
        return "Product details are required"
    fields = ("name", "category", "style", "kind", "price", "image", "stock")
    for field in fields:
        if field not in product:
            return f"Missing {field}"
    if "name" in product and (
        not isinstance(product["name"], str)
        or not 2 <= len(product["name"].strip()) <= 100
    ):
        return "Invalid product name"
    if "category" in product and product["category"] not in ("Men", "Women"):
        return "Invalid category"
    if "style" in product and product["style"] not in ("Casual", "Ethnic"):
        return "Invalid style"
    if "kind" in product and product["kind"] not in ("single", "set"):
        return "Invalid product type"
    if "price" in product:
        kind = product.get("kind")
        allowed = (399, 499) if kind == "single" else (699, 799) if kind == "set" else ()
        if type(product["price"]) is not int or product["price"] not in allowed:
            return "Price must follow the approved single-item or set price rules"
    if "image" in product:
        image = urlparse(product["image"]) if isinstance(product["image"], str) else None
        if not image or image.scheme not in ("http", "https") or not image.netloc:
            return "Image must be a valid HTTP or HTTPS URL"
    if "stock" in product and (
        type(product["stock"]) is not int or not 0 <= product["stock"] <= 100000
    ):
        return "Invalid stock quantity"
    if "sizes" in product and (
        not isinstance(product["sizes"], list)
        or not 1 <= len(product["sizes"]) <= len(SIZES)
        or any(not isinstance(size, str) or size not in SIZES for size in product["sizes"])
        or len(set(product["sizes"])) != len(product["sizes"])
    ):
        return "Choose one or more valid sizes"
    if "tag" in product and (
        not isinstance(product["tag"], str) or len(product["tag"]) > 30
    ):
        return "Invalid product label"
    return None


def product_payload(product, product_id):
    return {
        "id": product_id,
        "name": product["name"].strip(),
        "category": product["category"],
        "style": product["style"],
        "kind": product["kind"],
        "price": product["price"],
        "image": product["image"],
        "stock": product["stock"],
        "tag": (product.get("tag") or "NEW ARRIVAL").strip(),
        "sizes": product.get("sizes", sorted(SIZES, key=("S", "M", "L", "XL", "XXL").index)),
    }


def order_record(row):
    return {
        "orderId": row["id"],
        "createdAt": row["created_at"],
        "address": json.loads(row["customer_json"]),
        "items": json.loads(row["items_json"]),
        "total": row["total"],
        "paymentStatus": row["payment_status"],
        "status": row["order_status"],
    }


init_db()


@app.after_request
def security_headers(response):
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


@app.errorhandler(413)
def request_too_large(_error):
    return jsonify(error="Request body is too large"), 413


@app.errorhandler(sqlite3.Error)
def database_error(error):
    app.logger.exception("Order database operation failed: %s", error)
    return jsonify(error="Order storage is temporarily unavailable"), 500


@app.get("/")
def home():
    return send_from_directory(BASE / "public", "index.html")


@app.get("/api/health")
def health():
    return jsonify(ok=True)


@app.get("/api/products")
def products():
    return jsonify(read_products())


@app.post("/api/orders")
def create_order():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify(error="Invalid JSON"), 400
    address = data.get("address")
    cart = data.get("items")
    if not isinstance(address, dict) or not isinstance(cart, list) or not 1 <= len(cart) <= 50:
        return jsonify(error="Enter valid delivery details and add 1–50 items to your bag"), 400
    for key in ("name", "street", "city", "state"):
        value = address.get(key)
        if not isinstance(value, str) or not 2 <= len(value.strip()) <= 180:
            return jsonify(error=f"Invalid {key}"), 400
    phone = address.get("phone")
    pin = address.get("pin")
    if not isinstance(phone, str) or not re.fullmatch(r"[6-9]\d{9}", phone):
        return jsonify(error="Invalid mobile number"), 400
    if not isinstance(pin, str) or not re.fullmatch(r"\d{6}", pin):
        return jsonify(error="Invalid PIN code"), 400
    landmark = address.get("landmark", "")
    if not isinstance(landmark, str) or len(landmark) > 180:
        return jsonify(error="Invalid landmark"), 400

    catalog = read_products()
    checked_items = []
    for item in cart:
        if not isinstance(item, dict):
            return jsonify(error="Invalid product selection"), 400
        product_id = item.get("id", item.get("productId"))
        product = next((entry for entry in catalog if entry["id"] == product_id), None)
        if product is None and type(product_id) is int and 0 <= product_id < len(catalog):
            product = catalog[product_id]
        quantity = item.get("quantity", 1)
        if (
            product is None
            or not isinstance(item.get("size"), str)
            or item["size"] not in SIZES
            or not isinstance(item.get("color"), str)
            or item["color"] not in COLORS
            or type(quantity) is not int
            or not 1 <= quantity <= 20
        ):
            return jsonify(error="Invalid product, size, colour, or quantity"), 400
        if item["size"] not in product.get("sizes", SIZES):
            return jsonify(error="The selected size is not available for this product"), 400
        if quantity > product["stock"]:
            return jsonify(error=f"{product['name']} has only {product['stock']} in stock"), 409
        checked_items.append(
            {
                "id": product["id"],
                "name": product["name"],
                "price": product["price"],
                "size": item["size"],
                "color": item["color"],
                "quantity": quantity,
            }
        )
    total = sum(item["price"] * item["quantity"] for item in checked_items)
    order_id = f"TRD-{secrets.token_hex(6).upper()}"
    clean_address = {
        "name": address["name"].strip(),
        "phone": phone,
        "street": address["street"].strip(),
        "city": address["city"].strip(),
        "state": address["state"].strip(),
        "pin": pin,
        "landmark": landmark.strip(),
    }
    DB.parent.mkdir(parents=True, exist_ok=True)
    with connect() as db:
        db.execute(
            """INSERT INTO orders
               (id, created_at, customer_json, items_json, total, payment_status, order_status)
               VALUES (?, ?, ?, ?, ?, 'pending', 'PAYMENT_PENDING')""",
            (
                order_id,
                datetime.now(timezone.utc).isoformat(),
                json.dumps(clean_address),
                json.dumps(checked_items),
                total,
            ),
        )
    return jsonify(
        orderId=order_id, total=total, status="PAYMENT_PENDING", paymentStatus="pending"
    ), 201


@app.get("/api/admin/summary")
def admin_summary():
    denied = admin_required()
    if denied:
        return denied
    with connect() as db:
        orders = [order_record(row) for row in db.execute(
            "SELECT * FROM orders ORDER BY created_at DESC"
        )]
    return jsonify(
        totalOrders=len(orders),
        totalRevenue=sum(order["total"] for order in orders if order["paymentStatus"] == "verified"),
        totalProducts=len(read_products()),
        pendingPayment=sum(order["paymentStatus"] == "pending" for order in orders),
        recentOrders=orders[:8],
    )


@app.get("/api/admin/orders")
def admin_orders():
    denied = admin_required()
    if denied:
        return denied
    with connect() as db:
        rows = db.execute("SELECT * FROM orders ORDER BY created_at DESC LIMIT 200").fetchall()
    return jsonify(orders=[order_record(row) for row in rows])


@app.patch("/api/admin/orders/<order_id>/payment")
def update_payment(order_id):
    denied = admin_required()
    if denied:
        return denied
    data = request.get_json(silent=True)
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("status"), str)
        or data["status"] not in PAYMENT_STATUSES
    ):
        return jsonify(error="Invalid payment status"), 400
    if data["status"] == "verified" and data.get("confirmSettlement") is not True:
        return jsonify(error="Confirm actual settlement was independently verified before marking paid"), 400
    with connect() as db:
        result = db.execute(
            "UPDATE orders SET payment_status=? WHERE id=?", (data["status"], order_id)
        )
    if result.rowcount == 0:
        return jsonify(error="Order not found"), 404
    return jsonify(orderId=order_id, paymentStatus=data["status"])


@app.patch("/api/admin/orders/<order_id>/status")
def update_order_status(order_id):
    denied = admin_required()
    if denied:
        return denied
    data = request.get_json(silent=True)
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("status"), str)
        or data["status"] not in ORDER_STATUSES
    ):
        return jsonify(error="Invalid order status"), 400
    with connect() as db:
        row = db.execute("SELECT payment_status FROM orders WHERE id=?", (order_id,)).fetchone()
        if row is None:
            return jsonify(error="Order not found"), 404
        if data["status"] not in ("PAYMENT_PENDING", "CANCELLED") and row["payment_status"] != "verified":
            return jsonify(error="Verify payment before processing this order"), 409
        db.execute("UPDATE orders SET order_status=? WHERE id=?", (data["status"], order_id))
    return jsonify(orderId=order_id, status=data["status"])


@app.get("/api/admin/products")
def admin_products():
    denied = admin_required()
    if denied:
        return denied
    return jsonify(products=read_products())


@app.post("/api/admin/products")
def add_product():
    denied = admin_required()
    if denied:
        return denied
    data = request.get_json(silent=True)
    if isinstance(data, dict) and data.keys() - {
        "name", "category", "style", "kind", "price", "image", "stock", "tag", "sizes"
    }:
        return jsonify(error="Unsupported product fields"), 400
    error = product_error(data)
    if error:
        return jsonify(error=error), 400
    catalog = read_products()
    base_id = re.sub(r"[^a-z0-9]+", "-", data["name"].strip().lower()).strip("-")[:60]
    if not base_id:
        return jsonify(error="Product name must contain letters or numbers"), 400
    product_id = base_id
    if any(product["id"] == product_id for product in catalog):
        product_id = f"{base_id}-{secrets.token_hex(2)}"
    product = product_payload(data, product_id)
    catalog.append(product)
    save_products(catalog)
    return jsonify(product=product), 201


@app.route("/api/admin/products/<product_id>", methods=["PUT", "DELETE"])
def manage_product(product_id):
    denied = admin_required()
    if denied:
        return denied
    catalog = read_products()
    index = next((i for i, product in enumerate(catalog) if product["id"] == product_id), None)
    if index is None:
        return jsonify(error="Product not found"), 404
    if request.method == "DELETE":
        catalog.pop(index)
        save_products(catalog)
        return jsonify(ok=True)
    changes = request.get_json(silent=True)
    if not isinstance(changes, dict):
        return jsonify(error="Invalid JSON"), 400
    allowed_fields = {"name", "category", "style", "kind", "price", "image", "stock", "tag", "sizes"}
    if changes.keys() - allowed_fields:
        return jsonify(error="Unsupported product fields"), 400
    updated = {**catalog[index], **changes, "id": product_id}
    error = product_error(updated)
    if error:
        return jsonify(error=error), 400
    updated["name"] = updated["name"].strip()
    updated["tag"] = (updated.get("tag") or "").strip()
    catalog[index] = updated
    save_products(catalog)
    return jsonify(product=updated)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "5000")), debug=False)
