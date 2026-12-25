// Capture REAL customer-app screens (development web build + stub API) as
// screen-agent fixtures: the exact snapshot Milo would send plus a JPEG
// screenshot of the same frame. Throwaway harness — not part of the app.
//
//   EXPO_PUBLIC_AGENT_EVAL=1 EXPO_PUBLIC_AUTH_MODE=local EXPO_PUBLIC_API_URL=http://127.0.0.1:4599 \
//     npx expo export -p web --dev --output-dir /tmp/milk-web      (in milk_customer)
//   node stub-api.mjs 4599 &
//   node capture.mjs /tmp/milk-web fixtures        (exported build)
//   node capture.mjs http://127.0.0.1:8089 fixtures (Metro: npx expo start --web --port 8089)
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/tmp/eval-tools/node_modules/playwright-core');
const [webRoot = '/tmp/milk-web', outDir = 'fixtures'] = process.argv.slice(2);
// webRoot may be a URL (Metro web dev server) instead of an exported folder.
const baseUrl = /^https?:/.test(webRoot) ? webRoot.replace(/\/$/, '') : null;
const PORT = 8088;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ttf': 'font/ttf', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = join(webRoot, path);
  if (!existsSync(file) || path.endsWith('/')) file = join(webRoot, 'index.html');
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end();
  }
}).listen(PORT, '127.0.0.1');

const screens = [
  { name: 'products-permission-prompt', route: '/products', keepPrompts: true },
  { name: 'home', route: '/home' },
  { name: 'products', route: '/products' },
  { name: 'cart', route: '/cart' },
  { name: 'my-dairy', route: '/my-dairy' },
  { name: 'profile', route: '/profile' },
  { name: 'order', route: '/orders/00000000-0000-4000-8000-000000005000' },
  { name: 'notifications', route: '/notifications' },
  { name: 'wallet', route: '/wallet' },
];

const browser = await chromium.launch({ executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`, headless: true });
const page = await browser.newPage({ viewport: { width: 412, height: 892 }, deviceScaleFactor: 1 });
const consoleErrors = [];
page.on('pageerror', (error) => consoleErrors.push(String(error)));
await page.goto(baseUrl ? `${baseUrl}/` : `http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle', timeout: 300000 });
await page.waitForFunction(() => Boolean(globalThis.__miloEval), null, { timeout: 60000 });
await page.evaluate(() => globalThis.__miloEval.signIn());
// Warm-up: sign-in lands on its own start screen first.
await page.waitForTimeout(3000);
await page.evaluate(() => globalThis.__miloEval.navigate('/home'));
await page.waitForTimeout(3000);
await mkdir(outDir, { recursive: true });
const summary = [];
// A person dismisses the one-time permission prompts ("Not now").
const dismissPrompts = async () => {
  for (let i = 0; i < 5; i += 1) {
    const notNow = page.getByText('Not now', { exact: true });
    if (!(await notNow.count())) return;
    await notNow.first().click().catch(() => undefined);
    await page.waitForTimeout(600);
  }
};
for (const screen of screens) {
  await page.evaluate((route) => globalThis.__miloEval.navigate(route), screen.route);
  await page.waitForTimeout(3500);
  if (!screen.keepPrompts) { await dismissPrompts(); await page.waitForTimeout(800); }
  const route = await page.evaluate(() => location.pathname);
  const snapshot = await page.evaluate((r) => globalThis.__miloEval.snapshot(r), route);
  const jpeg = await page.screenshot({ type: 'jpeg', quality: 55 });
  const imageBase64 = jpeg.toString('base64');
  await writeFile(join(outDir, `${screen.name}.json`), JSON.stringify({ screen: screen.name, route, snapshot, imageBase64 }, null, 2));
  await writeFile(join(outDir, `${screen.name}.jpg`), jpeg);
  summary.push({ screen: screen.name, route, elements: snapshot.elements.length, lists: (snapshot.lists ?? []).map((l) => `${l.listId}:${l.items.length}`), imageBytes: imageBase64.length });
}
console.log(JSON.stringify({ summary, pageErrors: consoleErrors.slice(0, 5) }, null, 2));
await browser.close();
server.close();
