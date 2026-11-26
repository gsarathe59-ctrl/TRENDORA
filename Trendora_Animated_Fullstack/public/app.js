'use strict';

const SIZE_OPTIONS = ['S', 'M', 'L', 'XL', 'XXL'];
const COLOR_OPTIONS = ['Black', 'White', 'Beige', 'Blue', 'Pink'];
const PRICE_FORMAT = new Intl.NumberFormat('en-IN');
const storageKeys = { cart: 'trendora-cart-v2', wishlist: 'trendora-wishlist-v2', recent: 'trendora-recent-v2' };
let products = [];
let currentFilter = 'All';
let cart = readStored(storageKeys.cart, []);
let wishlist = new Set(readStored(storageKeys.wishlist, []));
let recentlyViewed = readStored(storageKeys.recent, []);
let currentOrderId = '';
let savedTitle = document.title;
let toastTimer;
let revealObserver;

const $ = selector => document.querySelector(selector);
const productsHost = $('#products');
const emptyState = $('#emptyState');

function initCursorAnimation() {
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  if (!finePointer.matches || reducedMotion.matches) return;

  const dot = element('div', 'cursor-dot');
  const ring = element('div', 'cursor-ring');
  document.body.append(dot, ring);

  let pointerX = -100;
  let pointerY = -100;
  let ringX = pointerX;
  let ringY = pointerY;
  let lastTrailAt = 0;
  let moving = true;
  let frameId;

  function renderCursor() {
    ringX += (pointerX - ringX) * 0.16;
    ringY += (pointerY - ringY) * 0.16;
    ring.style.transform = `translate3d(${ringX}px, ${ringY}px, 0)`;
    if (Math.abs(pointerX - ringX) + Math.abs(pointerY - ringY) > 0.2) {
      frameId = requestAnimationFrame(renderCursor);
    } else {
      frameId = undefined;
    }
  }

  function startCursorRender() {
    if (!frameId) frameId = requestAnimationFrame(renderCursor);
  }

  document.addEventListener('pointermove', event => {
    pointerX = event.clientX;
    pointerY = event.clientY;
    dot.style.transform = `translate3d(${pointerX}px, ${pointerY}px, 0)`;
    dot.style.opacity = '1';
    ring.style.opacity = '1';
    startCursorRender();

    const now = performance.now();
    if (moving && now - lastTrailAt > 55) {
      const trail = element('div', 'cursor-trail');
      trail.style.transform = `translate3d(${pointerX}px, ${pointerY}px, 0)`;
      document.body.append(trail);
      trail.addEventListener('animationend', () => trail.remove(), { once: true });
      lastTrailAt = now;
    }
  }, { passive: true });

  document.addEventListener('pointerover', event => {
    const target = event.target;
    const interactive = target.closest('a, button, input, select, textarea, label, [role="button"]');
    ring.classList.toggle('active', Boolean(interactive));
  });

  document.addEventListener('pointerdown', () => ring.classList.add('clicked'));
  document.addEventListener('pointerup', () => ring.classList.remove('clicked'));
  document.addEventListener('pointerleave', () => {
    moving = false;
    dot.style.opacity = '0';
    ring.style.opacity = '0';
  });
  document.addEventListener('pointerenter', () => { moving = true; });

  finePointer.addEventListener?.('change', () => {
    dot.remove();
    ring.remove();
  });
}

function readStored(key, fallback) {
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return fallback;
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch (error) {
    console.warn(`Could not read ${key} from local storage:`, error);
    return fallback;
  }
}

function saveStored(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn(`Could not save ${key} to local storage:`, error);
    showToast('Your browser could not save this preference on this device.', true);
  }
}

function money(value) {
  return `₹${PRICE_FORMAT.format(value)}`;
}

function showToast(message, isError = false) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.toggle('error', isError);
  toast.classList.add('visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 2600);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeSelect(label, values, selected, className) {
  const select = element('select', className);
  select.setAttribute('aria-label', label);
  for (const value of values) {
    const option = element('option', '', value);
    option.value = value;
    option.selected = value === selected;
    select.append(option);
  }
  return select;
}

function getVisibleProducts() {
  const search = $('#searchInput').value.trim().toLocaleLowerCase();
  const size = $('#sizeFilter').value;
  const maxPrice = Number($('#priceFilter').value) || Infinity;
  let visible = products.filter(product => {
    const tag = String(product.tag || '').toLocaleLowerCase();
    const matchesCategory = currentFilter === 'All' ||
      (currentFilter === 'Wishlist' ? wishlist.has(product.id) :
        currentFilter === 'Trending' ? tag.includes('trending') :
          currentFilter === 'New Arrivals' ? tag.includes('new arrival') :
            currentFilter === 'Best Sellers' ? tag.includes('best seller') :
              product.category === currentFilter || product.style === currentFilter);
    const matchesSearch = !search || `${product.name} ${product.category} ${product.style} ${product.tag}`.toLocaleLowerCase().includes(search);
    return matchesCategory && matchesSearch && product.price <= maxPrice &&
      (!size || (product.sizes || SIZE_OPTIONS).includes(size)) && product.stock > 0;
  });
  const sorting = $('#sortFilter').value;
  if (sorting === 'price-low') visible = visible.slice().sort((a, b) => a.price - b.price);
  if (sorting === 'price-high') visible = visible.slice().sort((a, b) => b.price - a.price);
  if (sorting === 'name') visible = visible.slice().sort((a, b) => a.name.localeCompare(b.name));
  return visible;
}

function createProductCard(product) {
  const card = element('article', 'product-card');
  const photo = element('div', 'product-photo');
  const image = element('img');
  image.src = product.image;
  image.alt = product.name;
  image.loading = 'lazy';
  image.decoding = 'async';
  image.addEventListener('error', () => {
    image.removeAttribute('src');
    image.hidden = true;
    photo.classList.add('image-unavailable');
  }, { once: true });

  const tag = element('span', 'product-tag', product.tag || 'NEW SEASON');
  const heart = element('button', `wishlist-button${wishlist.has(product.id) ? ' saved' : ''}`, wishlist.has(product.id) ? '♥' : '♡');
  heart.type = 'button';
  heart.setAttribute('aria-label', `${wishlist.has(product.id) ? 'Remove' : 'Add'} ${product.name} ${wishlist.has(product.id) ? 'from' : 'to'} wishlist`);
  heart.setAttribute('aria-pressed', String(wishlist.has(product.id)));
  heart.addEventListener('click', () => toggleWishlist(product.id));

  const openButton = element('button', 'product-open', 'VIEW DETAILS');
  openButton.type = 'button';
  openButton.addEventListener('click', () => openProduct(product.id));
  photo.append(image, tag, heart, openButton);

  const details = element('div', 'product-meta');
  details.append(element('div', 'product-category', `${product.category} · ${product.style}`));
  const name = element('button', 'product-name', product.name);
  name.type = 'button';
  name.addEventListener('click', () => openProduct(product.id));
  details.append(name);

  const price = element('div', 'product-price');
  price.append(element('strong', '', money(product.price)), element('span', '', product.kind === 'set' ? 'Co-ord / set' : 'Single piece'));
  if (product.stock <= 5) price.append(element('span', 'stock-note', `Only ${product.stock} left`));
  details.append(price);

  const options = element('div', 'quick-options');
  const availableSizes = product.sizes || SIZE_OPTIONS;
  const size = makeSelect('Choose a size', availableSizes, availableSizes.includes('M') ? 'M' : availableSizes[0]);
  const color = makeSelect('Choose a colour', COLOR_OPTIONS, 'Black');
  options.append(size, color);
  details.append(options);

  const addButton = element('button', 'quick-add', 'ADD TO BAG +');
  addButton.type = 'button';
  addButton.addEventListener('click', () => addToCart(product.id, size.value, color.value));
  details.append(addButton);
  card.append(photo, details);
  return card;
}

function revealCards() {
  const cards = productsHost.querySelectorAll('.product-card');
  if (!('IntersectionObserver' in window)) {
    cards.forEach(card => card.classList.add('visible'));
    return;
  }
  if (!revealObserver) {
    revealObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          entry.target.classList.add('visible');
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.06, rootMargin: '0px 0px 40px 0px' });
  }
  cards.forEach(card => revealObserver.observe(card));
}

function drawProducts() {
  const visible = getVisibleProducts();
  productsHost.replaceChildren(...visible.map(createProductCard));
  productsHost.setAttribute('aria-busy', 'false');
  emptyState.hidden = visible.length > 0;
  $('#resultsLine').textContent = `${visible.length} ${visible.length === 1 ? 'style' : 'styles'} to explore`;
  updateFilterCounts();
  revealCards();
}

function updateFilterCounts() {
  $('#wishlistCount').textContent = wishlist.size;
  $('#savedFilterCount').textContent = wishlist.size;
  document.querySelectorAll('.filter-pill').forEach(button => {
    button.classList.toggle('active', button.dataset.filter === currentFilter);
  });
}

function toggleWishlist(id) {
  if (wishlist.has(id)) wishlist.delete(id);
  else wishlist.add(id);
  saveStored(storageKeys.wishlist, [...wishlist]);
  drawProducts();
  drawRecent();
}

function addToCart(id, size, color) {
  const product = products.find(entry => entry.id === id);
  if (!product) return showToast('This style is no longer available.', true);
  const match = cart.find(item => item.id === id && item.size === size && item.color === color);
  if (match) {
    if (match.quantity >= Math.min(product.stock, 20)) return showToast('Maximum available quantity is already in your bag.', true);
    match.quantity += 1;
  } else {
    cart.push({ id, size, color, quantity: 1 });
  }
  saveCart();
  refreshCart();
  const bag = $('#cartToggle');
  bag.classList.remove('bag-pop');
  void bag.offsetWidth;
  bag.classList.add('bag-pop');
  showToast(`${product.name} added to your bag.`);
}

function saveCart() {
  saveStored(storageKeys.cart, cart);
}

function cartLines() {
  return cart.map((item, index) => ({
    ...item, index, product: products.find(product => product.id === item.id)
  })).filter(item => item.product);
}

function refreshCart() {
  const lines = cartLines();
  const count = lines.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = lines.reduce((sum, item) => sum + item.product.price * item.quantity, 0);
  $('#cartCount').textContent = count;
  $('#drawerCount').textContent = `(${count})`;
  $('#cartSubtotal').textContent = money(subtotal);
  $('#cartEmpty').hidden = lines.length > 0;
  $('#cartSummary').hidden = lines.length === 0;
  const host = $('#cartItems');
  host.replaceChildren(...lines.map(item => createCartRow(item)));
  renderCheckoutSummary();
}

function createCartRow(item) {
  const row = element('div', 'cart-row');
  const image = element('img');
  image.src = item.product.image;
  image.alt = '';
  image.loading = 'lazy';
  row.append(image);
  const description = element('div');
  description.append(element('h3', '', item.product.name));
  description.append(element('p', '', `Size ${item.size} · ${item.color}`));
  const quantity = element('div', 'quantity-control');
  const decrease = element('button', '', '−');
  decrease.type = 'button';
  decrease.setAttribute('aria-label', `Decrease ${item.product.name} quantity`);
  decrease.addEventListener('click', () => updateQuantity(item.index, -1));
  const quantityValue = element('span', '', item.quantity);
  const increase = element('button', '', '+');
  increase.type = 'button';
  increase.setAttribute('aria-label', `Increase ${item.product.name} quantity`);
  increase.addEventListener('click', () => updateQuantity(item.index, 1));
  quantity.append(decrease, quantityValue, increase);
  description.append(quantity);
  const remove = element('button', 'remove-item', 'REMOVE');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    cart.splice(item.index, 1);
    saveCart();
    refreshCart();
  });
  description.append(remove);
  row.append(description, element('strong', '', money(item.product.price * item.quantity)));
  return row;
}

function updateQuantity(index, delta) {
  const item = cart[index];
  if (!item) return;
  const product = products.find(entry => entry.id === item.id);
  if (delta > 0 && item.quantity >= Math.min(product?.stock || 0, 20)) {
    showToast('Maximum available quantity is already in your bag.', true);
    return;
  }
  item.quantity += delta;
  if (item.quantity <= 0) cart.splice(index, 1);
  saveCart();
  refreshCart();
}

function setDrawer(open) {
  const drawer = $('#cartDrawer');
  drawer.classList.toggle('open', open);
  drawer.setAttribute('aria-hidden', String(!open));
  $('#scrim').classList.toggle('visible', open);
  document.body.classList.toggle('drawer-open', open);
  if (open) drawer.querySelector('.close-button').focus();
  else $('#cartToggle').focus();
}

function rememberViewed(id) {
  recentlyViewed = [id, ...recentlyViewed.filter(productId => productId !== id)].slice(0, 4);
  saveStored(storageKeys.recent, recentlyViewed);
  drawRecent();
}

function openProduct(id, updateHistory = true) {
  const product = products.find(entry => entry.id === id);
  if (!product) return;
  const wasOpen = $('#detailDialog').open;
  if (!wasOpen) savedTitle = document.title;
  const host = $('#detailContent');
  const image = element('img', 'detail-image');
  image.src = product.image;
  image.alt = product.name;
  image.loading = 'lazy';
  const copy = element('div', 'detail-copy');
  copy.append(element('p', 'eyebrow', `${product.category} · ${product.style} EDIT`));
  const title = element('h2', '', product.name);
  title.id = 'detailName';
  copy.append(title);
  copy.append(element('div', 'detail-price', money(product.price)));
  copy.append(element('p', '', product.kind === 'set'
    ? 'A considered set, made for easy styling from day to night.'
    : 'An easy-to-wear favourite, thoughtfully chosen for your everyday wardrobe.'));
  copy.append(element('p', '', product.stock > 0 ? `${product.stock} available · Easy everyday styling` : 'Currently out of stock'));
  const sizeLabel = element('label', '', 'Choose your size');
  const availableSizes = product.sizes || SIZE_OPTIONS;
  const size = makeSelect('Choose your size', availableSizes, availableSizes.includes('M') ? 'M' : availableSizes[0]);
  sizeLabel.append(size);
  const colorLabel = element('label', '', 'Choose your colour');
  const color = makeSelect('Choose your colour', COLOR_OPTIONS, 'Black');
  colorLabel.append(color);
  const add = element('button', 'button button-dark full-button', product.stock > 0 ? 'ADD TO BAG' : 'OUT OF STOCK');
  add.type = 'button';
  add.disabled = product.stock < 1;
  add.addEventListener('click', () => {
    addToCart(id, size.value, color.value);
    $('#detailDialog').close();
  });
  copy.append(sizeLabel, colorLabel, add);
  const relatedProducts = products
    .filter(entry => entry.id !== id && entry.category === product.category)
    .sort((a, b) => Number(b.style === product.style) - Number(a.style === product.style))
    .slice(0, 3);
  const relatedSection = element('section', 'related-products');
  relatedSection.append(element('h3', '', 'You may also like'));
  const relatedGrid = element('div', 'related-grid');
  relatedProducts.forEach(related => {
    const relatedButton = element('button', 'related-card');
    relatedButton.type = 'button';
    const relatedImage = element('img');
    relatedImage.src = related.image;
    relatedImage.alt = '';
    relatedImage.loading = 'lazy';
    relatedButton.append(relatedImage, element('span', '', related.name), element('strong', '', money(related.price)));
    relatedButton.addEventListener('click', () => openProduct(related.id));
    relatedGrid.append(relatedButton);
  });
  relatedSection.append(relatedGrid);
  host.replaceChildren(image, copy, relatedSection);
  rememberViewed(id);
  document.title = `${product.name} — TRENDORA`;
  const description = document.querySelector('meta[name="description"]');
  description.content = `${product.name} for ${product.category.toLowerCase()} — ${money(product.price)}. Discover the Trendora ${product.style.toLowerCase()} edit.`;
  document.querySelector('meta[property="og:title"]').content = document.title;
  document.querySelector('meta[property="og:description"]').content = description.content;
  if (updateHistory) history.pushState({ product: id }, '', `?product=${encodeURIComponent(id)}`);
  if (!wasOpen) $('#detailDialog').showModal();
}

function closeProduct() {
  const dialog = $('#detailDialog');
  if (dialog.open) dialog.close();
}

function drawRecent() {
  const recent = recentlyViewed.map(id => products.find(product => product.id === id)).filter(Boolean);
  const section = $('#recentSection');
  section.hidden = recent.length === 0;
  const host = $('#recentProducts');
  host.replaceChildren(...recent.map(createProductCard));
  revealCards();
}

function renderCheckoutSummary() {
  const lines = cartLines();
  $('#checkoutItems').replaceChildren(...lines.map(item => {
    const row = element('div', 'checkout-item');
    row.append(element('span', '', `${item.quantity} × ${item.product.name} · ${item.size} · ${item.color}`));
    row.append(element('strong', '', money(item.product.price * item.quantity)));
    return row;
  }));
  $('#checkoutTotal').textContent = money(lines.reduce((sum, item) => sum + item.product.price * item.quantity, 0));
}

function openCheckout() {
  if (!cartLines().length) {
    showToast('Your bag is empty. Find your next favourite first.', true);
    return;
  }
  setDrawer(false);
  renderCheckoutSummary();
  $('#checkoutError').textContent = '';
  $('#checkoutDialog').showModal();
}

function createUpiQr(upiUrl) {
  const host = $('#dynamicQr');
  host.replaceChildren();
  try {
    if (typeof QRCode === 'function') {
      new QRCode(host, { text: upiUrl, width: 210, height: 210, correctLevel: QRCode.CorrectLevel.M });
      return;
    }
  } catch (error) {
    console.warn('Local QR rendering failed; using the QR image fallback:', error);
  }
  const image = element('img');
  image.alt = 'UPI payment QR code';
  image.width = 210;
  image.height = 210;
  image.src = `https://api.qrserver.com/v1/create-qr-code/?size=210x210&data=${encodeURIComponent(upiUrl)}`;
  image.addEventListener('error', () => {
    host.textContent = 'QR could not be loaded. Use the UPI app button below.';
  }, { once: true });
  host.append(image);
}

async function submitOrder(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.reportValidity()) return;
  const button = $('#placeOrderButton');
  const errorMessage = $('#checkoutError');
  errorMessage.textContent = '';
  button.disabled = true;
  button.textContent = 'SAVING YOUR ORDER…';
  const fields = new FormData(form);
  const address = Object.fromEntries(fields.entries());
  const orderItems = cartLines().map(item => ({
    id: item.id,
    size: item.size,
    color: item.color,
    quantity: item.quantity
  }));
  try {
    const response = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address, items: orderItems })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'We could not save your order.');
    currentOrderId = result.orderId;
    $('#orderReference').textContent = currentOrderId;
    $('#paymentTotal').textContent = PRICE_FORMAT.format(result.total);
    const upiUrl = new URL('upi://pay');
    upiUrl.search = new URLSearchParams({
      pa: 'gsarathe58@ybl',
      pn: 'GOURAV SARATHE',
      am: Number(result.total).toFixed(2),
      cu: 'INR',
      tn: `Trendora ${currentOrderId}`
    }).toString();
    $('#upiPayLink').href = upiUrl.toString();
    createUpiQr(upiUrl.toString());
    cart = [];
    saveCart();
    refreshCart();
    $('#checkoutDialog').close();
    $('#paymentDialog').showModal();
  } catch (error) {
    errorMessage.textContent = error.message || 'We could not save your order. Please try again.';
  } finally {
    button.disabled = false;
    button.innerHTML = 'SAVE ADDRESS & CONTINUE TO UPI <span>→</span>';
  }
}

function setFilter(filter) {
  currentFilter = filter;
  drawProducts();
  $('#shop').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadProducts() {
  try {
    const response = await fetch('/api/products', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Catalog request failed (${response.status})`);
    const result = await response.json();
    if (!Array.isArray(result)) throw new Error('The product catalog could not be read.');
    products = result;
    const existingIds = new Set(products.map(product => product.id));
    const previousCartCount = cart.length;
    cart = cart.filter(item => item && typeof item === 'object' &&
      existingIds.has(item.id) && SIZE_OPTIONS.includes(item.size) &&
      COLOR_OPTIONS.includes(item.color) && Number.isInteger(item.quantity) &&
      item.quantity > 0 && item.quantity <= 20);
    wishlist = new Set([...wishlist].filter(id => typeof id === 'string' && existingIds.has(id)));
    recentlyViewed = recentlyViewed.filter(id => existingIds.has(id));
    if (cart.length !== previousCartCount) {
      saveCart();
      showToast('Unavailable items were removed from your bag.', true);
    }
    saveStored(storageKeys.wishlist, [...wishlist]);
    saveStored(storageKeys.recent, recentlyViewed);
    const suggestions = $('#searchSuggestions');
    suggestions.replaceChildren(...products.map(product => {
      const option = element('option');
      option.value = product.name;
      return option;
    }));
    drawProducts();
    refreshCart();
    drawRecent();
    const requestedProduct = new URLSearchParams(location.search).get('product');
    if (requestedProduct) openProduct(requestedProduct, false);
  } catch (error) {
    console.error('Unable to load the Trendora catalog:', error);
    productsHost.replaceChildren(element('p', 'catalog-error', 'We could not load the collection. Please refresh the page or try again shortly.'));
    productsHost.setAttribute('aria-busy', 'false');
    $('#resultsLine').textContent = '';
    showToast('The collection could not be loaded.', true);
  }
}

document.querySelectorAll('.filter-pill').forEach(button => button.addEventListener('click', () => setFilter(button.dataset.filter)));
document.querySelectorAll('[data-category]').forEach(link => link.addEventListener('click', () => {
  currentFilter = link.dataset.category;
  drawProducts();
  $('#mainNav').classList.remove('open');
  $('#menuToggle').setAttribute('aria-expanded', 'false');
}));
$('#searchInput').addEventListener('input', drawProducts);
$('#sizeFilter').addEventListener('change', drawProducts);
$('#priceFilter').addEventListener('change', drawProducts);
$('#sortFilter').addEventListener('change', drawProducts);
$('#clearFilters').addEventListener('click', () => {
  currentFilter = 'All';
  $('#searchInput').value = '';
  $('#sizeFilter').value = '';
  $('#priceFilter').value = '';
  $('#sortFilter').value = 'featured';
  drawProducts();
});
$('#wishlistToggle').addEventListener('click', event => {
  const showingWishlist = currentFilter !== 'Wishlist';
  currentFilter = showingWishlist ? 'Wishlist' : 'All';
  event.currentTarget.setAttribute('aria-pressed', String(showingWishlist));
  drawProducts();
  $('#shop').scrollIntoView({ behavior: 'smooth' });
});
$('#cartToggle').addEventListener('click', () => setDrawer(true));
$('#scrim').addEventListener('click', () => setDrawer(false));
document.querySelectorAll('[data-close-drawer]').forEach(button => button.addEventListener('click', () => setDrawer(false)));
$('#checkoutButton').addEventListener('click', openCheckout);
$('#addressForm').addEventListener('submit', submitOrder);
document.querySelectorAll('[data-close-detail]').forEach(button => button.addEventListener('click', closeProduct));
document.querySelectorAll('[data-close-checkout]').forEach(button => button.addEventListener('click', () => $('#checkoutDialog').close()));
document.querySelectorAll('[data-close-payment]').forEach(button => button.addEventListener('click', () => $('#paymentDialog').close()));
$('#detailDialog').addEventListener('close', () => {
  document.title = savedTitle;
  const description = document.querySelector('meta[name="description"]');
  description.content = 'Discover considered everyday fashion, new-season styles and curated outfit sets at Trendora. Find your style, made for every day.';
  document.querySelector('meta[property="og:title"]').content = 'TRENDORA — Find your everyday';
  document.querySelector('meta[property="og:description"]').content = 'New season. New perspective. Discover your next favourite look.';
  if (new URLSearchParams(location.search).has('product')) history.replaceState({}, '', location.pathname);
});
window.addEventListener('popstate', () => {
  const productId = new URLSearchParams(location.search).get('product');
  if (productId) openProduct(productId, false);
  else if ($('#detailDialog').open) $('#detailDialog').close();
});
$('#menuToggle').addEventListener('click', event => {
  const nav = $('#mainNav');
  const open = !nav.classList.contains('open');
  nav.classList.toggle('open', open);
  event.currentTarget.setAttribute('aria-expanded', String(open));
  event.currentTarget.setAttribute('aria-label', open ? 'Close navigation' : 'Open navigation');
});
window.addEventListener('scroll', () => {
  document.querySelector('.site-header').classList.toggle('scrolled', window.scrollY > 8);
}, { passive: true });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#cartDrawer').classList.contains('open')) setDrawer(false);
});
$('#year').textContent = new Date().getFullYear();
initCursorAnimation();
loadProducts();
