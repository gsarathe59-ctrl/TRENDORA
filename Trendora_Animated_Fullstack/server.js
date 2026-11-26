'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const PRODUCTS_FILE = path.join(__dirname, 'products.json');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const SIZES = new Set(['S', 'M', 'L', 'XL', 'XXL']);
const COLORS = new Set(['Black', 'White', 'Beige', 'Blue', 'Pink']);
const ORDER_STATUSES = new Set(['PAYMENT_PENDING', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED']);
const PAYMENT_STATUSES = new Set(['pending', 'verified', 'failed']);
const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(ORDERS_FILE)) fs.writeFileSync(ORDERS_FILE, '[]\n', { flag: 'wx' });

function readProducts() {
  const products = JSON.parse(fs.readFileSync(PRODUCTS_FILE, 'utf8'));
  if (!Array.isArray(products)) throw new Error('Product catalog must be an array');
  return products;
}

function readOrders() {
  const orders = JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf8'));
  if (!Array.isArray(orders)) throw new Error('Order store must be an array');
  return orders;
}

function writeJson(file, value) {
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  fs.renameSync(temporary, file);
}

function respond(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(body));
  return true;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', chunk => {
      if (tooLarge) return;
      body += chunk;
      if (Buffer.byteLength(body, 'utf8') > 65536) {
        tooLarge = true;
        body = '';
        reject(Object.assign(new Error('Request body is too large'), { status: 413 }));
        req.resume();
      }
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function validAddress(address) {
  return address && typeof address === 'object' &&
    ['name', 'street', 'city', 'state'].every(key =>
      typeof address[key] === 'string' && address[key].trim().length >= 2 && address[key].trim().length <= 180) &&
    typeof address.phone === 'string' && /^[6-9]\d{9}$/.test(address.phone) &&
    typeof address.pin === 'string' && /^\d{6}$/.test(address.pin) &&
    (address.landmark === undefined || (typeof address.landmark === 'string' && address.landmark.length <= 180));
}

function validateProduct(product) {
  if (!product || typeof product !== 'object' || Array.isArray(product)) return 'Product details are required';
  const fields = ['name', 'category', 'style', 'kind', 'price', 'image', 'stock'];
  for (const field of fields) {
    if (product[field] === undefined) return `Missing ${field}`;
  }
  if (product.name !== undefined && (typeof product.name !== 'string' || product.name.trim().length < 2 || product.name.trim().length > 100)) return 'Invalid product name';
  if (product.category !== undefined && !['Men', 'Women'].includes(product.category)) return 'Invalid category';
  if (product.style !== undefined && !['Casual', 'Ethnic'].includes(product.style)) return 'Invalid style';
  if (product.kind !== undefined && !['single', 'set'].includes(product.kind)) return 'Invalid product type';
  if (product.price !== undefined) {
    const validPrice = product.kind === 'single' ? [399, 499].includes(product.price) :
      product.kind === 'set' ? [699, 799].includes(product.price) : false;
    if (!validPrice) return 'Price must follow the approved single-item or set price rules';
  }
  if (product.image !== undefined) {
    try {
      const image = new URL(product.image);
      if (!['http:', 'https:'].includes(image.protocol)) return 'Image must use HTTP or HTTPS';
    } catch {
      return 'Invalid image URL';
    }
  }
  if (product.stock !== undefined && (!Number.isInteger(product.stock) || product.stock < 0 || product.stock > 100000)) return 'Invalid stock quantity';
  if (product.tag !== undefined && (typeof product.tag !== 'string' || product.tag.length > 30)) return 'Invalid product label';
  if (product.sizes !== undefined &&
      (!Array.isArray(product.sizes) || product.sizes.length < 1 ||
       product.sizes.some(size => !SIZES.has(size)) || new Set(product.sizes).size !== product.sizes.length)) {
    return 'Choose one or more valid sizes';
  }
  return '';
}

function slugify(name) {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
}

function authorized(req) {
  const configured = process.env.TRENDORA_ADMIN_TOKEN || '';
  const supplied = req.headers['x-admin-token'] || '';
  if (!configured || typeof supplied !== 'string') return false;
  const expectedBuffer = Buffer.from(configured);
  const suppliedBuffer = Buffer.from(supplied);
  return expectedBuffer.length === suppliedBuffer.length && crypto.timingSafeEqual(expectedBuffer, suppliedBuffer);
}

function adminOnly(req, res) {
  if (authorized(req)) return true;
  respond(res, 401, { error: 'Admin authentication required' });
  return false;
}

function adminSummary(products, orders) {
  const verified = orders.filter(order => order.paymentStatus === 'verified');
  return {
    totalOrders: orders.length,
    totalRevenue: verified.reduce((total, order) => total + order.total, 0),
    totalProducts: products.length,
    pendingPayment: orders.filter(order => order.paymentStatus === 'pending').length,
    recentOrders: orders.slice(-8).reverse()
  };
}

async function handleApi(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/health') {
    return respond(res, 200, { ok: true });
  }
  if (req.method === 'GET' && url.pathname === '/api/products') {
    return respond(res, 200, readProducts());
  }
  if (req.method === 'POST' && url.pathname === '/api/orders') {
    const input = await parseBody(req);
    if (!isRecord(input) || !validAddress(input.address) || !Array.isArray(input.items) || input.items.length < 1 || input.items.length > 50) {
      return respond(res, 400, { error: 'Enter valid delivery details and add 1–50 items to your bag' });
    }
    const products = readProducts();
    const checkedItems = [];
    for (const item of input.items) {
      if (!item || typeof item !== 'object' ||
          !SIZES.has(item.size) || !COLORS.has(item.color) ||
          !Number.isInteger(item.quantity === undefined ? 1 : item.quantity) ||
          (item.quantity === undefined ? 1 : item.quantity) < 1 ||
          (item.quantity === undefined ? 1 : item.quantity) > 20) {
        return respond(res, 400, { error: 'Invalid product, size, colour, or quantity' });
      }
      const productId = item.id === undefined ? item.productId : item.id;
      const product = typeof productId === 'string'
        ? products.find(entry => entry.id === productId)
        : Number.isInteger(productId) && productId >= 0 ? products[productId] : undefined;
      if (!product) return respond(res, 400, { error: 'A selected product is no longer available' });
      if (!(product.sizes || [...SIZES]).includes(item.size)) return respond(res, 400, { error: 'The selected size is not available for this product' });
      const quantity = item.quantity === undefined ? 1 : item.quantity;
      if (quantity > product.stock) return respond(res, 409, { error: `${product.name} has only ${product.stock} in stock` });
      checkedItems.push({
        id: product.id,
        name: product.name,
        price: product.price,
        size: item.size,
        color: item.color,
        quantity
      });
    }
    const total = checkedItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
    const order = {
      id: `TRD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      createdAt: new Date().toISOString(),
      address: {
        name: input.address.name.trim(),
        phone: input.address.phone,
        street: input.address.street.trim(),
        city: input.address.city.trim(),
        state: input.address.state.trim(),
        pin: input.address.pin,
        landmark: (input.address.landmark || '').trim()
      },
      items: checkedItems,
      total,
      status: 'PAYMENT_PENDING',
      paymentStatus: 'pending'
    };
    const orders = readOrders();
    orders.push(order);
    writeJson(ORDERS_FILE, orders);
    return respond(res, 201, { orderId: order.id, total, status: order.status, paymentStatus: order.paymentStatus });
  }

  if (!url.pathname.startsWith('/api/admin/')) return false;
  if (!adminOnly(req, res)) return true;

  if (req.method === 'GET' && url.pathname === '/api/admin/summary') {
    return respond(res, 200, adminSummary(readProducts(), readOrders()));
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/orders') {
    return respond(res, 200, { orders: readOrders().slice(-200).reverse() });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/products') {
    return respond(res, 200, { products: readProducts() });
  }
  if (req.method === 'POST' && url.pathname === '/api/admin/products') {
    const product = await parseBody(req);
    const error = validateProduct(product);
    if (error) return respond(res, 400, { error });
    const products = readProducts();
    const baseId = slugify(product.name);
    if (!baseId) return respond(res, 400, { error: 'Product name must contain letters or numbers' });
    const id = products.some(entry => entry.id === baseId) ? `${baseId}-${crypto.randomBytes(2).toString('hex')}` : baseId;
    const created = {
      id,
      name: product.name.trim(),
      category: product.category,
      style: product.style,
      kind: product.kind,
      price: product.price,
      image: product.image,
      stock: product.stock,
      tag: (product.tag || 'NEW ARRIVAL').trim(),
      sizes: product.sizes || [...SIZES]
    };
    products.push(created);
    writeJson(PRODUCTS_FILE, products);
    return respond(res, 201, { product: created });
  }

  const productMatch = url.pathname.match(/^\/api\/admin\/products\/([a-z0-9-]+)$/);
  if (productMatch && ['PUT', 'DELETE'].includes(req.method)) {
    const products = readProducts();
    const index = products.findIndex(product => product.id === productMatch[1]);
    if (index < 0) return respond(res, 404, { error: 'Product not found' });
    if (req.method === 'DELETE') {
      products.splice(index, 1);
      writeJson(PRODUCTS_FILE, products);
      return respond(res, 200, { ok: true });
    }
    const changes = await parseBody(req);
    const editableFields = new Set(['name', 'category', 'style', 'kind', 'price', 'image', 'stock', 'tag', 'sizes']);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) ||
        Object.keys(changes).some(key => !editableFields.has(key))) {
      return respond(res, 400, { error: 'Invalid or unsupported product fields' });
    }
    const updated = { ...products[index], ...changes, id: products[index].id };
    const updatedError = validateProduct(updated);
    if (updatedError) return respond(res, 400, { error: updatedError });
    updated.name = updated.name.trim();
    updated.tag = (updated.tag || '').trim();
    products[index] = updated;
    writeJson(PRODUCTS_FILE, products);
    return respond(res, 200, { product: updated });
  }

  const orderMatch = url.pathname.match(/^\/api\/admin\/orders\/([^/]+)\/(payment|status)$/);
  if (orderMatch && req.method === 'PATCH') {
    const input = await parseBody(req);
    if (!isRecord(input)) return respond(res, 400, { error: 'Invalid order update' });
    const orders = readOrders();
    const order = orders.find(entry => entry.id === decodeURIComponent(orderMatch[1]));
    if (!order) return respond(res, 404, { error: 'Order not found' });
    if (orderMatch[2] === 'payment') {
      if (!PAYMENT_STATUSES.has(input.status)) return respond(res, 400, { error: 'Invalid payment status' });
      if (input.status === 'verified' && input.confirmSettlement !== true) {
        return respond(res, 400, { error: 'Confirm actual settlement was independently verified before marking paid' });
      }
      order.paymentStatus = input.status;
    } else {
      if (!ORDER_STATUSES.has(input.status)) return respond(res, 400, { error: 'Invalid order status' });
      if (input.status !== 'PAYMENT_PENDING' && order.paymentStatus !== 'verified' && input.status !== 'CANCELLED') {
        return respond(res, 409, { error: 'Verify payment before processing this order' });
      }
      order.status = input.status;
    }
    writeJson(ORDERS_FILE, orders);
    return respond(res, 200, { orderId: order.id, status: order.status, paymentStatus: order.paymentStatus });
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      const handled = await handleApi(req, res, url);
      if (!handled) respond(res, 404, { error: 'Not found' });
      return;
    }
    const requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const file = path.resolve(PUBLIC_DIR, `.${requested}`);
    if (!file.startsWith(`${PUBLIC_DIR}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': path.extname(file) === '.html' ? 'no-cache' : 'public, max-age=3600'
    });
    fs.createReadStream(file).pipe(res);
  } catch (error) {
    console.error(`[${new Date().toISOString()}] ${req.method} ${req.url}: ${error.message}`);
    if (!res.headersSent) respond(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong. Please try again.' });
    else res.destroy();
  }
});

server.listen(PORT, () => {
  console.log(`Trendora running at http://127.0.0.1:${PORT}`);
});
