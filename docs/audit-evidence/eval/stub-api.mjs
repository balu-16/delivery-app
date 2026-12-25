// Read-only stub of the customer API for rendering REAL app screens in a
// development web build (screen-agent comparison harness). Serves fixed demo
// data with the server's response shapes; logs every request so unknown
// endpoints are visible. Writes are not supported (the eval is one decision
// per screen). Usage: node stub-api.mjs [port]
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 4599);
const now = new Date('2026-12-25T09:00:00+05:30').toISOString();
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = uuid(1);
const ADDRESS = uuid(2);

const products = [
  ['Toned Milk', 'milk', [['500 ml', 2800], ['1 L', 5400]]],
  ['A2 Cow Milk', 'milk', [['500 ml', 4500], ['1 L', 8600]]],
  ['Buffalo Milk', 'milk', [['500 ml', 3600]]],
  ['Fresh Curd', 'curd', [['400 g', 3500], ['1 kg', 8000]]],
  ['Greek Yogurt', 'curd', [['100 g', 6000]]],
  ['Fresh Paneer', 'paneer', [['200 g', 9000]]],
  ['Malai Paneer', 'paneer', [['500 g', 21000]]],
  ['Salted Butter', 'butter', [['100 g', 5800]]],
  ['White Butter', 'butter', [['200 g', 12000]]],
  ['Cow Ghee', 'ghee', [['500 ml', 36500], ['1 L', 69000]]],
  ['Buttermilk', 'curd', [['500 ml', 2000]]],
  ['Fresh Cream', 'butter', [['200 ml', 7500]]],
  ['Cheese Slices', 'cheese', [['200 g', 14500]]],
  ['Mozzarella', 'cheese', [['200 g', 16000]]],
  ['Lassi', 'curd', [['200 ml', 2500]]],
  ['Khoa', 'ghee', [['250 g', 13000]]],
];
const outOfStock = new Set(['Mozzarella']);
const items = [];
products.forEach(([name, category, variants], p) => {
  variants.forEach(([variantName, price], v) => {
    items.push({
      productId: uuid(100 + p), name, description: `${name} from our farm partners.`, categoryId: category, categoryName: category[0].toUpperCase() + category.slice(1),
      brandId: null, variantId: uuid(1000 + p * 10 + v), variantName, sku: `SKU-${p}-${v}`, sellingPaise: String(price),
      mrpPaise: String(Math.round(price * (name === 'Cow Ghee' ? 1.15 : 1.0))), discountPercent: name === 'Cow Ghee' ? 13 : 0,
      availability: outOfStock.has(name) ? 'OUT_OF_STOCK' : 'IN_STOCK', maxPerOrder: 10, images: [],
    });
  });
});
const byName = (name, variant) => items.find((item) => item.name === name && (!variant || item.variantName === variant));
const cartLines = [[byName('Toned Milk', '500 ml'), 2], [byName('Fresh Paneer'), 1]].map(([item, qty]) => ({
  variantId: item.variantId, productId: item.productId, productName: item.name, variantName: item.variantName, image: null,
  quantity: String(qty), unitPricePaise: item.sellingPaise, currentUnitPricePaise: item.sellingPaise, mrpPaise: item.mrpPaise,
  lineSubtotalPaise: String(Number(item.sellingPaise) * qty),
}));
const statuses = ['OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERED', 'CANCELLED', 'DELIVERED', 'DELIVERED', 'DELIVERED', 'DELIVERED', 'DELIVERED', 'DELIVERED', 'DELIVERED', 'DELIVERED'];
const orders = statuses.map((status, i) => ({
  orderId: uuid(5000 + i), orderNumber: `DD-${10421 - i}`, status, paymentStatus: 'COD_PENDING', totalPaise: String(11800 + i * 1500),
  placedAt: new Date(Date.parse(now) - i * 86400000 * 2).toISOString(),
  items: [{ id: uuid(6000 + i), variantId: items[i % items.length].variantId, name: items[i % items.length].name, orderedQty: '2', unitPricePaise: items[i % items.length].sellingPaise }],
}));

const routes = [
  ['POST', /^\/dev\/auth\/token$/, (body) => ({ token: `eval-${body?.tokenUse ?? 'access'}` })],
  ['POST', /^\/v1\/customer\/auth\/bootstrap$/, () => ({ userId: USER, pool: 'CUSTOMER', sub: 'eval-customer', roles: ['CUSTOMER'], status: 'ACTIVE', emailVerified: true, authVersion: '1', riderStatus: null })],
  ['GET', /^\/v1\/customer\/me$/, () => ({ userId: USER, email: 'ravi@example.com', name: 'Ravi Kumar', locale: 'en', emailVerified: true })],
  ['GET', /^\/v1\/customer\/addresses$/, () => [{ label: 'HOME', id: ADDRESS, line1: '12 MG Road, Indiranagar', line2: 'Flat 4B', pincode: '560038', contactName: 'Ravi Kumar', contactPhone: '+919876543210', point: { lat: 12.97, lng: 77.64 }, isDefault: true, version: '1' }]],
  ['GET', /^\/v1\/customer\/delivery-settings$/, () => ({ locationRequired: false })],
  ['GET', /^\/v1\/customer\/catalog\/home/, () => ({ items, nextCursor: null })],
  ['GET', /^\/v1\/customer\/catalog\/preview$/, () => ({ items })],
  ['GET', /^\/v1\/customer\/catalog\/categories\/([^/?]+)\/products/, (_b, m) => ({ items: items.filter((item) => item.categoryId === m[1]), nextCursor: null })],
  ['GET', /^\/v1\/customer\/catalog\/categories/, () => ({ items: [['milk', 'Milk'], ['curd', 'Curd'], ['paneer', 'Paneer'], ['butter', 'Butter'], ['ghee', 'Ghee'], ['cheese', 'Cheese']].map(([id, name]) => ({ id, name })) })],
  ['GET', /^\/v1\/customer\/catalog\/search/, (_b, _m, url) => { const q = (url.searchParams.get('q') ?? '').toLowerCase(); return { items: items.filter((item) => item.name.toLowerCase().includes(q)), nextCursor: null }; }],
  ['GET', /^\/v1\/customer\/catalog\/products\/([^/?]+)/, (_b, m) => ({ items: items.filter((item) => item.productId === m[1]), nextCursor: null })],
  ['GET', /^\/v1\/customer\/favorites\/products/, () => ({ items: [byName('Fresh Curd', '400 g')], nextCursor: null })],
  ['GET', /^\/v1\/customer\/favorites/, () => ({ items: [byName('Fresh Curd', '400 g').productId], nextCursor: null })],
  ['GET', /^\/v1\/customer\/cart$/, () => ({ cartId: uuid(3), userId: USER, storeId: uuid(4), addressId: ADDRESS, version: 3, couponCode: null, lines: cartLines, issues: [] })],
  ['POST', /^\/v1\/customer\/cart\/quote/, () => ({ quoteId: uuid(7), expiresAt: new Date(Date.parse(now) + 600000).toISOString(), quote: { subtotalPaise: '14600', fees: [{ kind: 'DELIVERY_FEE', amountPaise: '2000' }], taxTotalPaise: '700', discountPaise: '0', totalPaise: '16600', amountDuePaise: '16600', wallet: null, issues: [] } })],
  ['GET', /^\/v1\/customer\/coupons\/available/, () => ({ items: [{ code: 'FRESH10', description: '10% off on orders above ₹200', minOrderPaise: '20000' }] })],
  ['GET', /^\/v1\/customer\/wallet\/ledger/, () => ({ items: [{ id: uuid(8), bucket: 'CASH', deltaPaise: '5000', reason: 'REFUND', createdAt: now }], nextCursor: null })],
  ['GET', /^\/v1\/customer\/wallet$/, () => ({ userId: USER, cashPaise: '12000', promoPaise: '3000', version: '2' })],
  ['GET', /^\/v1\/customer\/app-content/, () => []],
  ['GET', /^\/v1\/customer\/orders\/([^/?]+)\/tracking$/, () => ({ taskStatus: 'OUT_FOR_DELIVERY', eta: { minMinutes: 12, maxMinutes: 20 }, rider: null, riderLocation: null, destination: null })],
  ['GET', /^\/v1\/customer\/orders\/([^/?]+)$/, (_b, m) => orders.find((order) => order.orderId === m[1]) ?? orders[0]],
  ['GET', /^\/v1\/customer\/orders/, () => ({ items: orders, nextCursor: null })],
  ['GET', /^\/v1\/customer\/notifications\/unread-count$/, () => ({ count: 2 })],
  ['GET', /^\/v1\/customer\/notification-preferences$/, () => [{ category: 'ASSISTANT_UPDATES', enabled: true }]],
  ['GET', /^\/v1\/customer\/notifications$/, () => ({ items: [
    { id: uuid(9001), channel: 'PUSH', templateKey: 'order_out_for_delivery', title: 'Your order is on the way', body: 'DD-10421 will arrive in 12–20 minutes.', category: 'ORDER_UPDATES', class: 'TRANSACTIONAL', payload: {}, status: 'SENT', readAt: null, createdAt: now, sentAt: now },
    { id: uuid(9002), channel: 'PUSH', templateKey: 'refund', title: 'Refund added to your wallet', body: '₹50 was added to your wallet.', category: 'PAYMENTS', class: 'TRANSACTIONAL', payload: {}, status: 'SENT', readAt: null, createdAt: now, sentAt: now },
  ], nextCursor: null })],
  ['GET', /^\/v1\/customer\/tickets/, () => ({ items: [], nextCursor: null })],
  ['GET', /^\/v1\/customer\/referrals/, () => ({ enabled: true, code: 'AB12CD34EF56AB78', successfulReferrals: 1, rewardPaise: '5000', freeDeliveryAvailable: true })],
  ['GET', /^\/v1\/customer\/agent\/config/, () => ({ enabled: true, suggestedPrompts: [], maxMessageChars: 2000, disclosureVersion: '2', supportedLocales: ['en'], screenImageMode: 'primary_only' })],
  ['GET', /^\/v1\/customer\/me\/consents\/ai-assistant$/, () => ({ accepted: true, version: '2' })],
];

const unknown = new Set();
createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
  for (const [method, pattern, handler] of routes) {
    const match = pattern.exec(url.pathname);
    if (method === req.method && match) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(handler(body, match, url)));
      return;
    }
  }
  const key = `${req.method} ${url.pathname}`;
  if (!unknown.has(key)) { unknown.add(key); console.log(`stub: no route for ${key}`); }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ code: 'NOT_FOUND', traceId: 'stub' }));
}).listen(port, '127.0.0.1', () => console.log(`stub api on :${port}`));
