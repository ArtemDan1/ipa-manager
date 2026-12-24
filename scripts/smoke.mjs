// Launches a packaged build with a throwaway profile and drives it over CDP.
// Usage: node scripts/smoke.mjs <path to app executable>
// Meant for CI: it expects a machine with no Apple ID signed in and no iPhone.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const ZipStream = require('zip-stream').default || require('zip-stream');
const bplist = require('bplist-creator');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ipam-'));
fs.mkdirSync(path.join(profile, 'downloads'));
await new Promise((resolve, reject) => {
  const zip = new ZipStream();
  zip.pipe(fs.createWriteStream(path.join(profile, 'downloads', 'fixture_1.0.ipa'))).on('finish', resolve).on('error', reject);
  zip.entry(bplist({ itemName: 'Фикстура', softwareVersionBundleId: 'test.fixture' }), { name: 'iTunesMetadata.plist' },
    (e) => (e ? reject(e) : zip.finish()));
});

const app = spawn(process.argv[2], [`--user-data-dir=${profile}`, '--remote-debugging-port=9333'], { stdio: 'inherit' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(1000);
    const list = await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).catch(() => []);
    page = list.find((t) => t.type === 'page' && t.url.endsWith('index.html'));
  }
  assert(page, 'window did not open');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); };
  const cdp = (method, params) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    assert(!r.result.exceptionDetails, JSON.stringify(r.result.exceptionDetails));
    return r.result.result.value;
  };
  await sleep(3000);

  const auth = await run("window.api.call('auth:info')");
  console.log('auth:info', auth);
  assert.deepEqual(auth, { logged: false, error: '' }, 'ipatool did not run');

  const lib = await run("window.api.call('library')");
  console.log('library', lib.items);
  assert.equal(lib.items[0].name, 'Фикстура');
  assert.equal(lib.items[0].bundleID, 'test.fixture');

  console.log('devices', await run("window.api.call('devices')"));

  const shot = await cdp('Page.captureScreenshot', {});
  fs.mkdirSync('smoke', { recursive: true });
  fs.writeFileSync(`smoke/${process.platform}.png`, Buffer.from(shot.result.data, 'base64'));
  // the main screen, rendered with the signed-out data we have
  await run("document.querySelector('#login').hidden = true; document.querySelector('#shell').hidden = false; document.querySelector('[data-view=library]').click()");
  await sleep(4000);
  const shot2 = await cdp('Page.captureScreenshot', {});
  fs.writeFileSync(`smoke/${process.platform}-library.png`, Buffer.from(shot2.result.data, 'base64'));
  console.log('smoke OK');
} finally {
  app.kill();
}
process.exit(0);
