# TRENDORA

An all-season fashion storefront with a responsive catalog, wishlist, cart, prepaid UPI checkout and a token-protected store dashboard.

## Project layout

```text
Trendora_Animated_Fullstack/
|-- app.py                 # Flask API with SQLite order storage
|-- server.js              # Dependency-free Node.js API with JSON order storage
|-- products.json          # Shared catalog and approved prices
|-- requirements.txt       # Flask dependency for the optional Python server
|-- package.json           # npm start command for the Node server
|-- README.md
|-- START_HERE.txt
|-- data/                  # Created at runtime by Node; stores orders.json
`-- public/
    |-- index.html         # Storefront
    |-- styles.css         # Storefront and shared UI
    |-- app.js             # Catalog, filters, product details, cart and checkout
    |-- admin.html         # Protected dashboard UI
    |-- admin.css
    |-- admin.js
    `-- favicon.svg
```

## Requirements

- Node.js 18+ to run the default server. It has no third-party npm dependencies.
- Or Python 3.10+ to use the Flask server; install Flask from `requirements.txt`.
- Product photographs and the QR-code script are loaded from external services and need an internet connection.

## Start the Node.js backend (default)

In PowerShell, from this project directory:

```powershell
$env:TRENDORA_ADMIN_TOKEN = "replace-with-a-long-random-secret"
npm start
```

Open the storefront at **http://127.0.0.1:3000/** and the admin dashboard at **http://127.0.0.1:3000/admin.html**. No separate frontend server is required. The Node service stores orders in `data/orders.json`; the folder/file is created on first start.

## Start the Flask backend instead

Use this instead of Node, not at the same time: both backends share `products.json` but keep separate order stores.

```powershell
py -m venv .venv
.\.venv\Scripts\Activate.ps1
py -m pip install -r requirements.txt
$env:TRENDORA_ADMIN_TOKEN = "replace-with-a-long-random-secret"
py app.py
```

Open **http://127.0.0.1:5000/** or **http://127.0.0.1:5000/admin.html**. Flask stores orders in `orders.sqlite3`. Set `TRENDORA_DB` to choose another SQLite file. The Node and Flask servers share `products.json`, but keep their order stores separate.

Use a unique, long token in your own shell. The dashboard sends it in the `X-Admin-Token` header and keeps it only in the current browser session. If the environment variable is not configured, admin APIs remain locked.

## Shopping and checkout

1. Browse **Women**, **Men**, **Ethnic** or **Everyday**; search, sort, filter by price/size, or save a product to your wishlist.
2. Select a size and colour and add the item to your bag. Quantity controls and totals are available in the bag drawer.
3. Continue to checkout and enter the customer's name, Indian mobile number, complete street address, city, state and six-digit PIN. A landmark is optional.
4. The backend validates product IDs and variants, reads prices from `products.json`, checks stock and calculates the final amount. It ignores any client-supplied prices.
5. After the order is saved, the page creates a UPI intent and amount-specific QR for `gsarathe58@ybl`. Cash on Delivery is displayed as unavailable.
6. Scanning the QR or returning from a UPI app does **not** mark the order paid. Payment remains pending until actual settlement is independently verified.

Local smoke check:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/health
Invoke-RestMethod http://127.0.0.1:3000/api/products
```

Use port `5000` instead when running Flask. To test checkout, place a small test order from the storefront and confirm it appears in the dashboard with `pending` payment status. Do not treat a QR scan, payment-app redirect or customer-provided reference as verification.

## Admin dashboard

1. Set `TRENDORA_ADMIN_TOKEN` in the same PowerShell session before starting the backend.
2. Visit `/admin.html` on that server's local URL and enter the same token.
3. Review order totals and statuses; search and filter orders; manage products and stock; add, edit or remove catalog items.
4. Only use **Verified / paid** after checking settlement in the merchant's payment account. Processing/shipping statuses are blocked until payment is verified. Revenue counts verified orders only.

The admin token is a local starter authentication mechanism, not production user/account management. Never expose this backend directly to the public internet as-is.

## API overview

- `GET /api/health` — health check
- `GET /api/products` — public catalog
- `POST /api/orders` — validate and persist a prepaid order
- `GET /api/admin/summary` — admin counts and verified revenue
- `GET /api/admin/orders` — recent orders
- `PATCH /api/admin/orders/:id/payment` — payment status; verification requires explicit confirmation
- `PATCH /api/admin/orders/:id/status` — order fulfillment status
- `GET|POST /api/admin/products` and `PUT|DELETE /api/admin/products/:id` — product and stock management

All `/api/admin/*` requests require the `X-Admin-Token` header.

## Prices and payment safety

Approved prices are stored in the shared catalog and validated on product changes:

- Single items: ₹399 or ₹499
- Pairs and sets: ₹699 or ₹799

The UPI QR is a payment request, not a payment gateway. Before production, use a trusted payment provider: create payment orders on the backend, keep provider credentials in environment/secret storage, and verify signed webhooks on the backend (including signature, amount, currency, order ID and idempotency). Confirm status server-to-server with the provider before changing payment to verified. Deploy behind HTTPS and add proper admin accounts/authorization, rate limiting, audit logs, monitoring, privacy/retention rules, inventory reservation and shipping operations.

## Notes

- User cart, wishlist and recently viewed items are stored in that browser's local storage.
- Product image URLs and the QR library require network access; image loading is lazy for the product grid.
- If an image or QR service is unavailable, the rest of the storefront and UPI payment link remain available.
