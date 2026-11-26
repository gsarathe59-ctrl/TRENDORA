'use strict';

const TOKEN_KEY = 'trendora-admin-token';
const SIZES = [399, 499];
const SET_PRICES = [699, 799];
const money = value => `₹${new Intl.NumberFormat('en-IN').format(value)}`;
let token = sessionStorage.getItem(TOKEN_KEY) || '';
let orders = [];
let products = [];
let toastTimer;

const $ = selector => document.querySelector(selector);

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set('X-Admin-Token', token);
  if (options.body) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) {
      sessionStorage.removeItem(TOKEN_KEY);
      token = '';
      $('#dashboardPanel').hidden = true;
      $('#loginPanel').hidden = false;
    }
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

function toast(message, error = false) {
  const target = $('#adminToast');
  target.textContent = message;
  target.classList.toggle('error', error);
  target.classList.add('visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => target.classList.remove('visible'), 2600);
}

function setMessage(target, message, isError = false) {
  target.textContent = message;
  target.classList.toggle('error', isError);
}

async function loadDashboard(initialSummary = null) {
  try {
    const [summary, orderData, productData] = await Promise.all([
      initialSummary || api('/api/admin/summary'),
      api('/api/admin/orders'),
      api('/api/admin/products')
    ]);
    orders = orderData.orders || [];
    products = productData.products || [];
    $('#totalOrders').textContent = summary.totalOrders;
    $('#totalRevenue').textContent = money(summary.totalRevenue);
    $('#totalProducts').textContent = summary.totalProducts;
    $('#pendingPayments').textContent = summary.pendingPayment;
    $('#loginPanel').hidden = true;
    $('#dashboardPanel').hidden = false;
    renderOrders();
    renderProducts();
  } catch (error) {
    $('#loginError').textContent = error.message;
    if (!token) $('#loginPanel').hidden = false;
  }
}

function addStatusChip(parent, value) {
  const chip = document.createElement('span');
  chip.className = `status-chip ${String(value).toLowerCase()}`;
  chip.textContent = String(value).replaceAll('_', ' ');
  parent.append(chip);
}

function makeCell(row, className = '') {
  const cell = document.createElement('td');
  if (className) cell.className = className;
  row.append(cell);
  return cell;
}

function renderOrders() {
  const search = $('#orderSearch').value.trim().toLocaleLowerCase();
  const statusFilter = $('#orderFilter').value;
  const visible = orders.filter(order => {
    const matchesStatus = !statusFilter || order.status === statusFilter;
    const searchable = [
      order.orderId, order.address?.name, order.address?.phone,
      order.paymentStatus, order.status, ...(order.items || []).map(item => item.name)
    ].join(' ').toLocaleLowerCase();
    return matchesStatus && searchable.includes(search);
  });
  const tbody = $('#ordersList');
  tbody.replaceChildren(...visible.map(order => {
    const row = document.createElement('tr');
    const identity = makeCell(row);
    const orderId = document.createElement('strong');
    orderId.className = 'order-id';
    orderId.textContent = order.orderId;
    const customer = document.createElement('span');
    customer.className = 'order-customer';
    customer.textContent = `${order.address?.name || 'Customer'} · ${order.address?.phone || ''}`;
    const date = document.createElement('span');
    date.className = 'order-date';
    date.textContent = order.createdAt ? new Date(order.createdAt).toLocaleString() : '';
    identity.append(orderId, customer, date);

    const items = makeCell(row);
    for (const item of order.items || []) {
      const description = document.createElement('div');
      description.textContent = `${item.quantity || 1} × ${item.name} (${item.size}, ${item.color})`;
      items.append(description);
    }
    makeCell(row).textContent = money(order.total);
    const payment = makeCell(row);
    addStatusChip(payment, order.paymentStatus);
    const orderStatus = makeCell(row);
    const statusSelect = document.createElement('select');
    statusSelect.setAttribute('aria-label', `Update order status for ${order.orderId}`);
    for (const status of ['PAYMENT_PENDING', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED']) {
      const option = document.createElement('option');
      option.value = status;
      option.textContent = status.replaceAll('_', ' ');
      option.selected = order.status === status;
      statusSelect.append(option);
    }
    statusSelect.addEventListener('change', () => updateOrderStatus(order.orderId, statusSelect.value));
    orderStatus.append(statusSelect);

    const paymentAction = makeCell(row);
    const paymentSelect = document.createElement('select');
    paymentSelect.setAttribute('aria-label', `Update payment status for ${order.orderId}`);
    for (const status of ['pending', 'failed', 'verified']) {
      const option = document.createElement('option');
      option.value = status;
      option.textContent = status === 'verified' ? 'Verified / paid' : status;
      option.selected = order.paymentStatus === status;
      paymentSelect.append(option);
    }
    const paymentButton = document.createElement('button');
    paymentButton.className = 'verify-button';
    paymentButton.type = 'button';
    paymentButton.textContent = 'SAVE PAYMENT';
    paymentButton.addEventListener('click', () => updatePayment(order.orderId, paymentSelect.value));
    paymentAction.append(paymentSelect, paymentButton);
    return row;
  }));
  $('#ordersEmpty').hidden = visible.length > 0;
}

async function updateOrderStatus(orderId, status) {
  try {
    await api(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status })
    });
    const order = orders.find(item => item.orderId === orderId);
    if (order) order.status = status;
    renderOrders();
    toast('Order status updated.');
  } catch (error) {
    setMessage($('#orderMessage'), error.message, true);
    await loadDashboard();
  }
}

async function updatePayment(orderId, status) {
  const confirmation = status !== 'verified' ||
    window.confirm('Have you independently confirmed this payment settled in the merchant account?');
  if (!confirmation) {
    renderOrders();
    return;
  }
  try {
    await api(`/api/admin/orders/${encodeURIComponent(orderId)}/payment`, {
      method: 'PATCH',
      body: JSON.stringify({ status, ...(status === 'verified' ? { confirmSettlement: true } : {}) })
    });
    setMessage($('#orderMessage'), status === 'verified'
      ? 'Payment marked verified after your confirmation.'
      : 'Payment status updated.');
    await loadDashboard();
  } catch (error) {
    setMessage($('#orderMessage'), error.message, true);
  }
}

function renderProducts() {
  const host = $('#productAdminGrid');
  host.replaceChildren(...products.map(product => {
    const card = document.createElement('article');
    card.className = 'product-admin-card';
    const image = document.createElement('img');
    image.src = product.image;
    image.alt = '';
    image.loading = 'lazy';
    const content = document.createElement('div');
    const name = document.createElement('h3');
    name.textContent = product.name;
    const type = document.createElement('p');
    type.textContent = `${product.category} · ${product.style} · ${product.kind === 'set' ? 'Set' : 'Single'}`;
    const price = document.createElement('p');
    price.textContent = money(product.price);
    const stock = document.createElement('p');
    stock.className = 'stock-value';
    stock.textContent = `Stock: ${product.stock}`;
    const actions = document.createElement('div');
    actions.className = 'product-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'EDIT';
    edit.addEventListener('click', () => openProductForm(product));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'delete-product';
    remove.textContent = 'DELETE';
    remove.addEventListener('click', () => deleteProduct(product));
    actions.append(edit, remove);
    content.append(name, type, price, stock, actions);
    card.append(image, content);
    return card;
  }));
}

function updatePriceOptions(selectedPrice) {
  const kind = $('#productKind').value;
  const values = kind === 'set' ? SET_PRICES : SIZES;
  const select = $('#productPrice');
  select.replaceChildren(...values.map(price => {
    const option = document.createElement('option');
    option.value = price;
    option.textContent = money(price);
    option.selected = Number(selectedPrice) === price;
    return option;
  }));
}

function openProductForm(product = null) {
  const form = $('#productForm');
  form.reset();
  form.elements.id.value = product?.id || '';
  form.elements.name.value = product?.name || '';
  form.elements.category.value = product?.category || 'Women';
  form.elements.style.value = product?.style || 'Casual';
  form.elements.kind.value = product?.kind || 'single';
  form.elements.image.value = product?.image || '';
  form.elements.stock.value = product?.stock ?? 0;
  form.elements.tag.value = product?.tag || '';
  const sizes = product?.sizes || ['S', 'M', 'L', 'XL', 'XXL'];
  form.querySelectorAll('input[name="sizes"]').forEach(input => {
    input.checked = sizes.includes(input.value);
  });
  $('#productFormTitle').textContent = product ? 'Edit product' : 'Add a product';
  $('#productFormError').textContent = '';
  updatePriceOptions(product?.price || (product?.kind === 'set' ? SET_PRICES[0] : SIZES[0]));
  $('#productDialog').showModal();
}

async function saveProduct(event) {
  event.preventDefault();
  if (!event.currentTarget.reportValidity()) return;
  const button = $('#saveProductButton');
  button.disabled = true;
  const form = new FormData(event.currentTarget);
  const id = form.get('id');
  const product = {
    name: form.get('name').trim(),
    category: form.get('category'),
    style: form.get('style'),
    kind: form.get('kind'),
    price: Number(form.get('price')),
    image: form.get('image').trim(),
    stock: Number(form.get('stock')),
    tag: form.get('tag').trim(),
    sizes: form.getAll('sizes')
  };
  if (!product.sizes.length) {
    $('#productFormError').textContent = 'Choose at least one size.';
    button.disabled = false;
    return;
  }
  try {
    await api(id ? `/api/admin/products/${encodeURIComponent(id)}` : '/api/admin/products', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify(product)
    });
    $('#productDialog').close();
    setMessage($('#productMessage'), id ? 'Product details updated.' : 'Product added to the catalog.');
    await loadDashboard();
  } catch (error) {
    $('#productFormError').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function deleteProduct(product) {
  if (!window.confirm(`Delete "${product.name}" from the catalog? Existing orders will be preserved.`)) return;
  try {
    await api(`/api/admin/products/${encodeURIComponent(product.id)}`, { method: 'DELETE' });
    setMessage($('#productMessage'), 'Product removed. Existing orders are unchanged.');
    await loadDashboard();
  } catch (error) {
    setMessage($('#productMessage'), error.message, true);
  }
}

$('#loginForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  token = $('#adminToken').value;
  try {
    const summary = await api('/api/admin/summary');
    sessionStorage.setItem(TOKEN_KEY, token);
    $('#loginError').textContent = '';
    await loadDashboard(summary);
  } catch (error) {
    $('#loginError').textContent = error.message;
    token = '';
  } finally {
    button.disabled = false;
  }
});
$('#logoutButton').addEventListener('click', () => {
  sessionStorage.removeItem(TOKEN_KEY);
  token = '';
  $('#dashboardPanel').hidden = true;
  $('#loginPanel').hidden = false;
  $('#adminToken').value = '';
});
$('#ordersTab').addEventListener('click', () => {
  $('#ordersTab').classList.add('active');
  $('#ordersTab').setAttribute('aria-selected', 'true');
  $('#productsTab').classList.remove('active');
  $('#productsTab').setAttribute('aria-selected', 'false');
  $('#ordersPanel').hidden = false;
  $('#productsPanel').hidden = true;
});
$('#productsTab').addEventListener('click', () => {
  $('#productsTab').classList.add('active');
  $('#productsTab').setAttribute('aria-selected', 'true');
  $('#ordersTab').classList.remove('active');
  $('#ordersTab').setAttribute('aria-selected', 'false');
  $('#productsPanel').hidden = false;
  $('#ordersPanel').hidden = true;
});
$('#orderSearch').addEventListener('input', renderOrders);
$('#orderFilter').addEventListener('change', renderOrders);
$('#addProductButton').addEventListener('click', () => openProductForm());
$('#productKind').addEventListener('change', () => updatePriceOptions());
$('#productForm').addEventListener('submit', saveProduct);
$('#closeProductDialog').addEventListener('click', () => $('#productDialog').close());

if (token) loadDashboard();
