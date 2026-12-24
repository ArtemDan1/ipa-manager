'use strict';
const { app, BrowserWindow, ipcMain, session, shell, dialog, safeStorage } = require('electron');
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { ipaMeta } = require('./ipa-meta');

const WIN = process.platform === 'win32';
const IPATOOL_BIN = WIN ? 'ipatool.exe' : 'ipatool';
// a second copy would kill the first one's ipatool during startup cleanup
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

const USER_DIR = app.getPath('userData');
const DL_DIR = path.join(USER_DIR, 'downloads');
const HISTORY_DIR = path.join(USER_DIR, 'history');
fs.mkdirSync(DL_DIR, { recursive: true });
fs.mkdirSync(HISTORY_DIR, { recursive: true, mode: 0o700 });

let win;
const send = (ch, data) => win && !win.isDestroyed() && win.webContents.send(ch, data);

// ---------- jobs ----------
const jobs = new Map();
function setJob(id, patch) {
  const job = Object.assign(jobs.get(id) || { id }, patch);
  jobs.set(id, job);
  send('job', job);
  return job;
}
const cancels = new Map();
function startJob(title, kind, fn, { cancelable = false } = {}) {
  const id = crypto.randomUUID().slice(0, 8);
  const ctl = { cancelled: false, onCancel: null };
  if (cancelable) cancels.set(id, ctl);
  setJob(id, { title, kind, status: 'running', progress: null, log: '', cancelable });
  Promise.resolve()
    .then(() => fn((p) => setJob(id, p), ctl))
    .then((log) => setJob(id, { status: 'done', progress: 1, log: log || '' }))
    .catch((e) => setJob(id, ctl.cancelled ? { status: 'cancelled', log: 'Отменено' } : { status: 'error', log: String(e.message || e) }))
    .finally(() => cancels.delete(id));
  return id;
}
function cancelJob(id) {
  const ctl = cancels.get(id);
  if (!ctl) return false;
  ctl.cancelled = true;
  ctl.onCancel && ctl.onCancel();
  return true;
}

// ---------- ipatool ----------
function ipatoolPath() {
  const bundled = app.isPackaged
    ? path.join(process.resourcesPath, 'bin', IPATOOL_BIN)
    : path.join(__dirname, '..', 'resources', 'bin', IPATOOL_BIN);
  if (fs.existsSync(bundled)) return bundled;
  if (WIN) return IPATOOL_BIN;
  for (const p of ['/opt/homebrew/bin/ipatool', '/usr/local/bin/ipatool']) if (fs.existsSync(p)) return p;
  return 'ipatool';
}

// Windows has no system keychain backend in ipatool, only an encrypted file that
// needs a passphrase. Generate one per install and keep it protected by DPAPI.
let passphrase = null;
function keychainArgs() {
  if (!WIN) return [];
  if (!passphrase) {
    const file = path.join(USER_DIR, 'keychain.bin');
    try { passphrase = safeStorage.decryptString(fs.readFileSync(file)); } catch {
      passphrase = crypto.randomBytes(24).toString('hex');
      fs.writeFileSync(file, safeStorage.encryptString(passphrase));
    }
  }
  return ['--keychain-passphrase', passphrase];
}

const children = new Set();
function killChildren() { for (const c of children) try { c.kill('SIGKILL'); } catch { /* gone */ } children.clear(); }

function ipatool(args, { timeout = 600_000, onLine, onSpawn } = {}) {
  return new Promise((resolve) => {
    const child = spawn(ipatoolPath(), [...args, ...keychainArgs(), '--format', 'json', '--non-interactive'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    children.add(child); onSpawn && onSpawn(child);
    child.on('exit', () => children.delete(child));
    let out = '';
    let last = null;
    const onData = (buf) => {
      out += buf;
      for (const line of String(buf).split('\n')) {
        const t = line.trim();
        if (!t.startsWith('{')) continue;
        try { last = JSON.parse(t); onLine && onLine(last); } catch { /* partial line */ }
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 127, out: `ipatool не найден: ${e.message}`, json: null }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      // pick last valid JSON line from the full output (chunks may split lines)
      for (const line of out.split('\n')) {
        const t = line.trim();
        if (t.startsWith('{')) try { last = JSON.parse(t); } catch { /* ignore */ }
      }
      resolve({ code: code ?? 1, out, json: last });
    });
  });
}

const messages = (out) => out.split('\n').map((l) => {
  try { const d = JSON.parse(l); return d.error || d.message || ''; } catch { return l.trim(); }
}).filter(Boolean).join('\n').slice(-600);

async function authInfo() {
  const { code, out, json } = await ipatool(['auth', 'info'], { timeout: 30_000 });
  if (code === 0 && json && json.email) return { logged: true, email: json.email, name: json.name || '' };
  return { logged: false, error: code === 127 ? out : '' };
}

async function authLogin({ email, password, code }) {
  const args = ['auth', 'login', '-e', email, '-p', password];
  if (code) args.push('--auth-code', code);
  const r = await ipatool(args);
  const low = r.out.toLowerCase();
  const need2fa = ['2fa code is required', 'auth code', 'verification code'].some((k) => low.includes(k));
  const acc = await authInfo();
  const ok = r.code === 0 && acc.logged;
  return { ok, need2fa: need2fa && !ok, log: messages(r.out) };
}

// ---------- iTunes ----------
async function itunes(p, params) {
  const res = await fetch(`https://itunes.apple.com/${p}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(20_000) });
  return (await res.json()).results || [];
}

async function search(term) {
  term = String(term || '').trim();
  if (!term) return { apps: [] };
  try {
    let res = [];
    if (/^\d+$/.test(term)) {
      for (const country of ['ru', 'us']) { res = await itunes('lookup', { id: term, country }); if (res.length) break; }
      if (!res.length) return { apps: [{ id: Number(term), name: `ID ${term}`, note: 'Нет в App Store — можно скачать, если есть в покупках', bundleID: '', version: '', price: 0 }] };
    } else {
      res = await itunes('search', { term, entity: 'software', country: 'ru', limit: 30 });
    }
    return { apps: res.map((a) => ({ id: a.trackId, name: a.trackName, bundleID: a.bundleId, version: a.version, price: a.price || 0, icon: a.artworkUrl100 || a.artworkUrl60 || '', dev: a.artistName || '' })) };
  } catch (e) { return { apps: [], error: `iTunes API: ${e.message}` }; }
}

// ---------- purchase history storage ----------
const accountKey = (email) => crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
const historyFile = (email) => path.join(HISTORY_DIR, accountKey(email), 'purchases.json');
function readHistory(email) {
  try { return JSON.parse(fs.readFileSync(historyFile(email), 'utf8')); } catch { return {}; }
}
function saveHistory(email, found) {
  const file = historyFile(email);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const merged = Object.assign(readHistory(email), found);
  fs.writeFileSync(file + '.tmp', JSON.stringify(merged), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  return Object.keys(merged).length;
}

function walkItems(obj, out) {
  if (Array.isArray(obj)) { for (const v of obj) walkItems(v, out); return; }
  if (!obj || typeof obj !== 'object') return;
  const aid = obj.adamId ?? obj.adamID ?? obj.itemId ?? obj.trackId;
  let name = obj.name ?? obj.title ?? obj.itemName ?? obj.trackName ?? obj.nameForDisplay;
  if (typeof name !== 'string' && obj.localizedContent && typeof obj.localizedContent === 'object') {
    name = obj.localizedContent.nameForDisplay || obj.localizedContent.name;
  }
  if (aid && /^\d+$/.test(String(aid)) && typeof name === 'string') {
    let icon = '';
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string' && v.startsWith('http') && /artwork|icon|mzstatic|image/i.test(k + v)) { icon = v; break; }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const hit = Object.values(v).find((x) => typeof x === 'string' && x.includes('mzstatic'));
        if (hit) { icon = hit; break; }
      }
    }
    icon = icon.replace('{w}', '120').replace('{h}', '120').replace('{c}', 'bb').replace('-{q}', '').replace('{q}', '').replace('{f}', 'png');
    out[String(aid)] = { id: Number(aid), name, icon, kind: String(obj.kind || obj.mediaType || obj.itemType || ''), date: String(obj.purchaseDate || obj.date || '') };
  }
  for (const v of Object.values(obj)) walkItems(v, out);
}
const appsOnly = (found) => Object.fromEntries(Object.entries(found).filter(([, v]) => !/song|album|book|movie|tv|music|subscription|in-?app|macapp/i.test(v.kind)));

// emails Apple's own JSON exposes for the signed-in account
function collectIdentities(obj, out, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 12) return;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && /apple.?id|e.?mail|account.?name|primary.?email|login/i.test(k) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())) out.add(v.trim().toLowerCase());
    else if (v && typeof v === 'object') collectIdentities(v, out, depth + 1);
  }
}

// ---------- ipatool purchases ----------
async function ipatoolPurchases() {
  const apps = []; const seen = new Set();
  for (let page = 1; ; page++) {
    const r = await ipatool(['list-purchases', '--platform', 'iphone', '-l', '100', '-p', String(page)], { timeout: 180_000 });
    if (r.code !== 0 || !r.json) throw new Error(messages(r.out) || 'Не удалось загрузить покупки App Store');
    const chunk = r.json.apps || [];
    const fresh = chunk.filter((a) => !seen.has(String(a.id)));
    chunk.forEach((a) => seen.add(String(a.id)));
    apps.push(...fresh);
    if (!chunk.length || (r.json.totalCount != null && apps.length >= r.json.totalCount) || chunk.length < 100) break;
    if (!fresh.length) throw new Error('App Store повторил страницу списка покупок');
  }
  return apps;
}

const purchaseCache = new Map();
let historyJob = null;
let historyWin = null;

async function purchases({ refresh }) {
  const acc = await authInfo();
  if (!acc.logged) return { apps: [], error: 'Войдите в Apple ID' };
  const key = accountKey(acc.email);
  let warning = '';
  try {
    if (refresh || !purchaseCache.has(key)) purchaseCache.set(key, await ipatoolPurchases());
  } catch (e) { warning = e.message; }
  if (refresh) startHistorySync(acc.email);
  const apps = purchaseCache.get(key) || [];
  const site = readHistory(acc.email);
  const have = new Set(apps.map((a) => String(a.id)));
  const ids = [...new Set([...have, ...Object.keys(site)])];
  let live = new Set(); const icons = {};
  try {
    for (let i = 0; i < ids.length; i += 150) {
      for (const country of ['ru', 'us']) {
        for (const x of await itunes('lookup', { id: ids.slice(i, i + 150).join(','), country })) {
          live.add(String(x.trackId)); icons[x.trackId] = x.artworkUrl100 || x.artworkUrl60 || '';
        }
      }
    }
  } catch { live = null; }
  const removed = (id) => live !== null && !live.has(String(id));
  const norm = apps.map((a) => ({
    id: a.id, name: a.name || a.bundleID || '?', bundleID: a.bundleID || '', version: a.version || '',
    icon: icons[a.id] || site[a.id]?.icon || '', date: site[a.id]?.date || '', removed: removed(a.id),
  }));
  const extra = Object.entries(site).filter(([k]) => !have.has(k)).map(([k, v]) => ({
    ...v, bundleID: '', version: '', icon: icons[k] || v.icon || '', removed: removed(k), site: true,
  }));
  return { apps: [...extra, ...norm], warning, account: acc };
}

// ---------- Apple purchase history in an Electron window ----------
const HISTORY_URL = 'https://reportaproblem.apple.com/';
const MORE = /^(show|load|view|see) (?:more|older)(?: purchases| items| results| transactions)?$|^next page$|^ещ[её]$|^(?:показать|загрузить) (?:ещ[её]|больше)(?: покупок)?$/i;
const EMPTY = /no (?:eligible |recent )?purchases|no results|you (?:have no|haven't made any) purchases|нет покупок|покупок не найдено/i;
const SIGNIN_HOSTS = ['idmsa.apple.com', 'appleid.apple.com', 'account.apple.com'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HLOG = path.join(USER_DIR, 'history-sync.log');
const hlog = (...a) => { try { fs.appendFileSync(HLOG, `${new Date().toISOString()} ${a.join(' ')}\n`); } catch { /* ignore */ } };

function startHistorySync(email) {
  if (historyJob && jobs.get(historyJob)?.status === 'running') return historyJob;
  historyJob = startJob('История покупок Apple', 'history', async (update) => {
    const found = await collectHistory(email, (msg) => update({ log: msg }));
    const total = saveHistory(email, found);
    send('purchases-changed');
    return `Получено с сайта Apple: ${Object.keys(found).length}, всего сохранено: ${total}`;
  });
  return historyJob;
}

async function collectHistory(email, progress) {
  const expected = email.trim().toLowerCase();
  const ses = session.fromPartition(`persist:apple-${accountKey(email)}`);
  const hw = new BrowserWindow({
    width: 1000, height: 760, show: false, title: 'Apple — история покупок', parent: win,
    webPreferences: { session: ses, contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  historyWin = hw;
  if (WIN) hw.removeMenu();
  // (re)enable network capture once a renderer exists, and after every renderer swap
  const enableNet = () => dbg.sendCommand('Network.enable', { maxResourceBufferSize: 50 << 20, maxTotalBufferSize: 200 << 20 }).catch((e) => hlog('network', e.message));
  hw.webContents.on('did-start-navigation', (d) => { if (d.isMainFrame) enableNet(); });
  hw.webContents.on('dom-ready', enableNet);
  hw.webContents.setUserAgent(hw.webContents.getUserAgent().replace(/\s*(Electron|ipa-manager|IPA Manager)\/\S+/gi, ''));
  const found = {}; const identities = new Set(); const typed = new Set();
  const pending = new Map(); let responses = 0; let lastResponse = 0;
  const dbg = hw.webContents.debugger;
  hlog('start', email);
  // not awaited: before the first navigation there is no renderer and the command never answers
  try { dbg.attach('1.3'); } catch (e) { hlog('debugger', e.message); }
  dbg.on('message', async (_e, method, params) => {
    if (method === 'Network.responseReceived') {
      const host = new URL(params.response.url).hostname;
      const relevant = (host === 'reportaproblem.apple.com' || host.endsWith('.apple.com')) && ['XHR', 'Fetch'].includes(params.type);
      if (relevant && /json/i.test(params.response.mimeType) && params.response.status < 400) pending.set(params.requestId, params.response.url);
    } else if (method === 'Network.loadingFinished' && pending.has(params.requestId)) {
      const url = pending.get(params.requestId);
      try {
        const { body, base64Encoded } = await dbg.sendCommand('Network.getResponseBody', { requestId: params.requestId });
        const data = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString() : body);
        collectIdentities(data, identities);
        if (new URL(url).hostname === 'reportaproblem.apple.com') {
          const items = {}; walkItems(data, items);
          if (Object.keys(items).length || /purchase|order|history/i.test(new URL(url).pathname)) {
            Object.assign(found, appsOnly(items)); responses++; lastResponse = Date.now();
            hlog('json', new URL(url).pathname, 'items', Object.keys(items).length, 'apps total', Object.keys(found).length);
          }
        }
      } catch (e) { hlog('body', url, e.message); }
      pending.delete(params.requestId);
    } else if (method === 'Network.loadingFailed') pending.delete(params.requestId);
  });

  const allFrames = () => [hw.webContents.mainFrame, ...hw.webContents.mainFrame.framesInSubtree].filter((f, i, a) => a.indexOf(f) === i);
  const signinFrames = () => allFrames().filter((f) => { try { return SIGNIN_HOSTS.includes(new URL(f.url).hostname); } catch { return false; } });
  const onHistory = () => { try { return new URL(hw.webContents.getURL()).hostname === 'reportaproblem.apple.com'; } catch { return false; } };
  const bodyText = () => hw.webContents.executeJavaScript('document.body ? document.body.innerText : ""').catch(() => '');

  const mismatch = async (other) => {
    await ses.clearStorageData();
    throw new Error(`На сайте Apple выполнен вход в ${other}, а в ipatool — ${email}. Сессия сайта сброшена: войдите тем же Apple ID и нажмите «Обновить».`);
  };
  const checkIdentity = async () => {
    for (const t of typed) if (t !== expected) await mismatch(t);
    if (identities.size && !identities.has(expected)) await mismatch([...identities][0]);
  };

  try {
    progress('Открываю историю покупок Apple…');
    // don't await: Apple's page may never fire did-finish-load (long-polling, redirects)
    hw.loadURL(HISTORY_URL).catch((e) => hlog('loadURL', e.message));
    hw.webContents.on('did-navigate', (_e, u) => hlog('navigate', u));
    hw.webContents.on('did-fail-load', (_e, c, d, u) => hlog('fail', c, d, u));
    let deadline = Date.now() + 300_000; let shown = false; const t0 = Date.now();
    const reveal = (msg) => { if (!shown) { hlog('show', hw.webContents.getURL()); hw.show(); hw.focus(); shown = true; progress(msg); } };
    for (;;) {
      if (hw.isDestroyed()) throw new Error('Окно Apple закрыто. Нажмите «Обновить», чтобы повторить.');
      if (Date.now() > deadline) throw new Error('Не дождался входа на сайте Apple. Повторите обновление.');
      if (onHistory() && (responses || EMPTY.test(await bodyText()))) break;
      for (const f of signinFrames()) {
        reveal(`Войдите на сайте Apple как ${email} — данные подтянутся сами.`);
        try {
          const val = await f.executeJavaScript(`(() => {
            const el = document.querySelector('input#account_name_text_field, input[autocomplete="username"]');
            if (!el) return null;
            if (!el.value && !el.dataset.ipaFilled) {
              el.dataset.ipaFilled = '1';
              const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
              set.call(el, ${JSON.stringify(email)});
              el.dispatchEvent(new Event('input', { bubbles: true }));
            }
            return el.value;
          })()`);
          if (val && /@/.test(val)) {
            typed.clear(); typed.add(val.trim().toLowerCase());
            if (val.trim().toLowerCase() !== expected) progress(`Внимание: в форме Apple указан ${val.trim()}, а нужен ${email}.`);
          }
        } catch { /* frame navigated */ }
      }
      // sign-in form not detected (other host/iframe, button "Sign in") — show the window anyway
      if (Date.now() - t0 > 4000) reveal(`Войдите на сайте Apple как ${email} в открывшемся окне — данные подтянутся сами.`);
      await checkIdentity();
      await sleep(600);
    }
    // only a typed email from the moment of sign-in counts; frames are gone now
    await checkIdentity();
    hlog('history page ready, responses', responses);

    let stable = 0; deadline = Date.now() + 600_000;
    while (Date.now() < deadline) {
      if (hw.isDestroyed() || !onHistory()) throw new Error('Соединение с историей покупок Apple прервано.');
      const before = `${Object.keys(found).length}/${responses}`;
      const clicked = await hw.webContents.executeJavaScript(`(() => {
        const re = new RegExp(${JSON.stringify(MORE.source)}, 'i');
        const btn = [...document.querySelectorAll('button, a, [role=button]')].find((b) => re.test((b.innerText || '').trim()) && !b.disabled && b.offsetParent);
        if (btn) btn.click();
        for (const el of document.querySelectorAll('*')) {
          if (el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight;
        }
        window.scrollTo(0, document.documentElement.scrollHeight);
        const rows = document.querySelectorAll('li, [role=row], [class*=purchase], [class*=item]');
        if (rows.length) rows[rows.length - 1].scrollIntoView({ block: 'end' });
        return !!btn;
      })()`).catch(() => false);
      const [ww, wh] = hw.getContentSize();
      for (let i = 0; i < 6; i++) hw.webContents.sendInputEvent({ type: 'mouseWheel', x: Math.round(ww / 2), y: Math.round(wh / 2), deltaX: 0, deltaY: -800 });
      if (clicked) hlog('clicked more');
      await sleep(1800);
      await checkIdentity();
      if (before !== `${Object.keys(found).length}/${responses}` || clicked || pending.size || Date.now() - lastResponse < 5000) {
        stable = 0; progress(`Получаю историю Apple… приложений: ${Object.keys(found).length}`);
      } else if (++stable >= 6) break;
    }
    hlog('done scrolling, apps', Object.keys(found).length, 'responses', responses);
    if (!Object.keys(found).length && !EMPTY.test(await bodyText())) throw new Error('Apple не вернула записи приложений. Повторите обновление.');

    // Final account check: if the site exposed no email, compare with ipatool's own purchase list.
    if (!identities.size) {
      const own = purchaseCache.get(accountKey(email)) || [];
      const ids = new Set(own.map((a) => String(a.id)));
      const siteIds = Object.keys(found);
      if (ids.size >= 5 && siteIds.length >= 5 && !siteIds.some((id) => ids.has(id))) {
        await ses.clearStorageData();
        throw new Error(`История на сайте Apple не пересекается с покупками ${email} — похоже, на сайте другой Apple ID. Сессия сайта сброшена, войдите заново.`);
      }
    }
    return found;
  } finally {
    if (!hw.isDestroyed()) hw.destroy();
  }
}

function importFile(text, email) {
  const data = JSON.parse(text); const found = {};
  const entries = data?.log?.entries;
  if (entries) {
    for (const e of entries) {
      const c = e.response?.content || {};
      let t = c.text || '';
      if (c.encoding === 'base64') t = Buffer.from(t, 'base64').toString();
      if (/^\s*[{[]/.test(t)) try { walkItems(JSON.parse(t), found); } catch { /* skip */ }
    }
  } else walkItems(data, found);
  const apps = appsOnly(found);
  return { found: Object.keys(apps).length, total: saveHistory(email, apps) };
}

// ---------- download / library ----------
function download({ id, bundle, name }) {
  const target = id ? ['-i', String(id)] : ['-b', bundle];
  return startJob(`Скачивание · ${name || bundle || id}`, 'download', async (update, ctl) => {
    const acc = await authInfo();
    const info = id ? await appInfo(id).catch(() => null) : null;
    if (ctl.cancelled) throw new Error('Отменено');
    const total = info?.size || 0;
    const t0 = Date.now();
    // ipatool writes "<name>.ipa.tmp" plus "<name>.ipa.tmp.ipatool-parts/" — measure them for progress
    const tmpBytes = async () => {
      let sum = 0;
      const walk = async (p) => {
        const st = await fsp.stat(p).catch(() => null);
        if (!st || st.mtimeMs < t0 - 5000) return;
        if (st.isDirectory()) for (const f of await fsp.readdir(p).catch(() => [])) await walk(path.join(p, f));
        else sum += st.size;
      };
      for (const f of await fsp.readdir(DL_DIR)) if (f.includes('.tmp')) await walk(path.join(DL_DIR, f));
      return sum;
    };
    const tick = setInterval(async () => {
      const b = await tmpBytes().catch(() => 0);
      if (!b) return;
      const mb = (x) => Math.round(x / 1e6);
      update(total ? { progress: Math.min(0.99, b / total), log: `${mb(b)} из ${mb(total)} МБ` } : { log: `${mb(b)} МБ` });
    }, 1000);
    let r;
    try {
      r = await ipatool(['download', ...target, '-o', DL_DIR, '--purchase'], {
        timeout: 1_800_000,
        onSpawn: (child) => { ctl.onCancel = () => child.kill('SIGKILL'); },
        onLine: (j) => { if (typeof j.progress === 'number') update({ progress: j.progress / 100 }); },
      });
    } finally { clearInterval(tick); }
    if (ctl.cancelled) {
      for (const f of await fsp.readdir(DL_DIR)) {
        if (!f.includes('.tmp')) continue;
        const p = path.join(DL_DIR, f); const st = await fsp.stat(p).catch(() => null);
        if (st && st.mtimeMs >= t0 - 5000) await fsp.rm(p, { recursive: true, force: true, maxRetries: 10 });
      }
      throw new Error('Отменено');
    }
    const ok = r.code === 0 && r.json && r.json.success !== false && r.json.level !== 'error';
    if (!ok) throw new Error(messages(r.out) || 'Ошибка скачивания');
    if (r.json.output) {
      const meta = readMeta();
      meta[path.basename(r.json.output)] = { ...(info || {}), account: acc.email || '', name: (name && !/^ID \d+$/.test(name) ? name : info?.name) || '', bundleID: info?.bundleID || bundle || '' };
      writeMeta(meta);
    }
    send('library-changed');
    return r.json.output || '';
  }, { cancelable: true });
}

const META_FILE = path.join(DL_DIR, '.meta.json');
const readMeta = () => { try { return JSON.parse(fs.readFileSync(META_FILE, 'utf8')); } catch { return {}; } };
const writeMeta = (m) => fs.writeFileSync(META_FILE, JSON.stringify(m));
// ipatool names files "<bundle>_<id>_<ver>.ipa" or "<id>_<ver>.ipa"
const idFromFile = (f) => (f.match(/(?:^|_)(\d{6,})_/) || [])[1];

async function appInfo(id) {
  for (const country of ['ru', 'us']) {
    const [x] = await itunes('lookup', { id, country }).catch(() => []);
    if (x) return { size: Number(x.fileSizeBytes) || 0, name: x.trackName, icon: x.artworkUrl100 || x.artworkUrl60 || '', bundleID: x.bundleId, version: x.version };
  }
  return null;
}

async function library() {
  const names = (await fsp.readdir(DL_DIR)).filter((f) => f.endsWith('.ipa'));
  const meta = readMeta(); let dirty = false;
  const items = await Promise.all(names.map(async (file) => {
    const st = await fsp.stat(path.join(DL_DIR, file));
    const id = idFromFile(file);
    if (!meta[file]?.checked) {
      const local = await ipaMeta(path.join(DL_DIR, file));
      const web = id ? await appInfo(id).catch(() => null) : null;
      let site = null;
      if (id && !web?.icon) { const acc = await authInfo().catch(() => ({})); if (acc.logged) site = readHistory(acc.email)[id] || null; }
      const m = meta[file] || {};
      meta[file] = { ...m, checked: true, name: m.name || local?.name || web?.name || site?.name || '', bundleID: m.bundleID || local?.bundleID || web?.bundleID || '', icon: m.icon || web?.icon || local?.icon || site?.icon || '' };
      dirty = true;
    }
    const m = meta[file] || {};
    const version = (file.match(/_([\d.]+)\.ipa$/) || [])[1] || '';
    return { file, size: st.size, mtime: st.mtimeMs, account: m.account || '', id: id || '', name: m.name || '', icon: m.icon || '', bundleID: m.bundleID || '', version };
  }));
  if (dirty) writeMeta(meta);
  items.sort((a, b) => b.mtime - a.mtime);
  return { items, dir: DL_DIR };
}

// ---------- devices (usbmuxd, no libimobiledevice) ----------
const ios = () => require('appium-ios-device');
async function devices() {
  try {
    const { utilities } = ios();
    const { Usbmux, getDefaultSocket } = require('appium-ios-device/build/lib/usbmux');
    const mux = new Usbmux(await getDefaultSocket());
    let raw;
    try { raw = await mux.listDevices(); } finally { mux.close(); }
    // usbmuxd also lists phones paired over Wi-Fi; one phone can appear twice (USB + Network)
    const byUdid = new Map();
    for (const d of raw) {
      const p = d.Properties || {}; const udid = p.SerialNumber; if (!udid) continue;
      const usb = p.ConnectionType === 'USB';
      if (!byUdid.has(udid) || usb) byUdid.set(udid, usb ? 'USB' : 'Wi-Fi');
    }
    const list = await Promise.all([...byUdid].map(async ([udid, conn]) => {
      try {
        const info = await utilities.getDeviceInfo(udid);
        return { udid, conn, name: info.DeviceName || udid, ios: info.ProductVersion || '', model: info.ProductType || '' };
      } catch (e) {
        return { udid, conn, name: 'iPhone', ios: '', error: 'Разблокируйте iPhone и нажмите «Доверять»' };
      }
    }));
    list.sort((a, b) => (a.conn === 'USB' ? 0 : 1) - (b.conn === 'USB' ? 0 : 1));
    return { devices: list };
  } catch (e) {
    const error = WIN && /usbmuxd|ECONNREFUSED/i.test(e.message)
      ? 'Не найдена служба Apple для связи с iPhone. Установите приложение «Устройства Apple» из Microsoft Store (или iTunes), подключите iPhone и нажмите обновить.'
      : e.message;
    return { devices: [], error };
  }
}

function install({ udid, file }) {
  const local = path.join(DL_DIR, path.basename(file));
  if (!fs.existsSync(local)) throw new Error('Файл не найден');
  return startJob(`Установка · ${file}`, 'install', async (update) => {
    const { services } = ios();
    const remote = `/PublicStaging/${path.basename(file)}`;
    const afc = await services.startAfcService(udid);
    try {
      await afc.createDirectory('/PublicStaging').catch(() => {});
      const total = (await fsp.stat(local)).size; let sent = 0;
      const out = await afc.createWriteStream(remote, { autoDestroy: true });
      await new Promise((resolve, reject) => {
        const inp = fs.createReadStream(local);
        inp.on('data', (c) => { sent += c.length; update({ progress: 0.5 * sent / total, log: 'Копирую на iPhone…' }); });
        out.on('finish', resolve).on('close', resolve).on('error', reject);
        inp.on('error', reject);
        inp.pipe(out);
      });
    } finally { afc.close(); }
    update({ progress: 0.5, log: 'Устанавливаю…' });
    const proxy = await services.startInstallationProxyService(udid);
    try {
      const msgs = await proxy.installApplication(remote, {}, 1_800_000);
      const err = msgs.find((m) => m.Error);
      if (err) throw new Error(`${err.Error}${err.ErrorDescription ? ': ' + err.ErrorDescription : ''}`);
    } finally { proxy.close(); }
    return 'Установлено';
  });
}

// ---------- IPC ----------
const handlers = {
  'auth:info': () => authInfo(),
  'auth:login': (b) => authLogin(b),
  cancel: (id) => ({ ok: cancelJob(id) }),
  'auth:logout': async () => { await ipatool(['auth', 'revoke'], { timeout: 30_000 }); return { ok: true }; },
  'site:reset': async () => {
    const acc = await authInfo();
    if (historyWin && !historyWin.isDestroyed()) historyWin.destroy();
    if (acc.logged) await session.fromPartition(`persist:apple-${accountKey(acc.email)}`).clearStorageData();
    return { ok: true };
  },
  search: (q) => search(q),
  purchases: (b) => purchases(b || {}),
  import: async () => {
    const acc = await authInfo();
    if (!acc.logged) throw new Error('Войдите в Apple ID');
    const r = await dialog.showOpenDialog(win, { filters: [{ name: 'HAR / JSON', extensions: ['har', 'json'] }], properties: ['openFile'] });
    if (r.canceled) return null;
    return importFile(await fsp.readFile(r.filePaths[0], 'utf8'), acc.email);
  },
  download: (b) => ({ job: download(b) }),
  library: () => library(),
  devices: () => devices(),
  install: (b) => ({ job: install(b) }),
  delete: async ({ file }) => {
    await fsp.rm(path.join(DL_DIR, path.basename(file)), { force: true, maxRetries: 3 });
    const meta = readMeta(); delete meta[path.basename(file)]; writeMeta(meta);
    return { ok: true };
  },
  reveal: ({ file }) => { file ? shell.showItemInFolder(path.join(DL_DIR, path.basename(file))) : shell.openPath(DL_DIR); return { ok: true }; },
  jobs: () => [...jobs.values()],
};
for (const [name, fn] of Object.entries(handlers)) {
  ipcMain.handle(name, async (_e, arg) => {
    try { return { ok: true, data: await fn(arg) }; } catch (e) { return { ok: false, error: String(e.message || e) }; }
  });
}

const ICON = path.join(__dirname, '..', 'build', 'icon.png');
app.whenReady().then(() => {
  if (process.platform === 'darwin' && !app.isPackaged && fs.existsSync(ICON)) app.dock.setIcon(ICON);
  win = new BrowserWindow({ icon: ICON,
    width: 1280, height: 820, minWidth: 900, minHeight: 600, title: 'IPA Manager',
    ...(process.platform === 'darwin' && { titleBarStyle: 'hiddenInset' }), backgroundColor: '#FAFAF8',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  if (WIN) win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', killChildren);
process.on('exit', killChildren);
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { killChildren(); app.quit(); });
// ipatool left over from a crashed/force-killed previous run of this app
function killLeftovers() {
  try {
    if (WIN) {
      // only our own bundled binary, never another ipatool the user may be running
      const exe = ipatoolPath();
      if (!path.isAbsolute(exe)) return;
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-Process ipatool -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:IPATOOL_EXE } | Stop-Process -Force'],
        { env: { ...process.env, IPATOOL_EXE: exe }, windowsHide: true, timeout: 10_000, stdio: 'ignore' });
    } else {
      execFileSync('/usr/bin/pkill', ['-f', `ipatool .*${USER_DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`]);
    }
  } catch { /* none */ }
}
killLeftovers();
