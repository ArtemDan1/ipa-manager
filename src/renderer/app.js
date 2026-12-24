'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const call = window.api.call;
const WIN = window.api.platform === 'win32';
document.documentElement.dataset.os = window.api.platform;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TINTS = ['#2F80ED', '#17181C', '#E8553D', '#0F8A7E', '#8A4FD8', '#C98A0C', '#1E9E63', '#D6336C', '#3346D3'];
const tint = (s) => TINTS[[...String(s)].reduce((a, c) => a + c.charCodeAt(0), 0) % TINTS.length];
const icon = (a, cls = '') => a.icon
  ? `<img class="ic ${cls}" src="${esc(a.icon)}" alt="" loading="lazy">`
  : `<div class="ic ${cls}" style="background:${tint(a.name || a.id)}" aria-hidden="true">${esc((a.name || '?').trim()[0] || '?')}</div>`;
const DL = '<svg viewBox="0 0 24 24"><path d="M12 4v12M7 11l5 5 5-5M5 20h14"/></svg>';
const fmtSize = (b) => b > 1e9 ? (b / 1e9).toFixed(1).replace('.', ',') + ' ГБ' : Math.round(b / 1e6) + ' МБ';
const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };

let account = null, pur = [], subs = [], filter = 'all', devs = [], selDev = '';
const jobs = new Map();

// ---------- auth ----------
async function init() {
  let a;
  try { a = await call('auth:info'); } catch (e) { a = { logged: false, error: e.message }; }
  if (!a.logged) return showLogin(a.error);
  account = a;
  $('#login').hidden = true; $('#shell').hidden = false;
  $('#accName').textContent = a.name || 'Apple ID';
  $('#accEmail').textContent = a.email;
  $('#avatar').textContent = (a.name || a.email)[0].toUpperCase();
  setSite('idle');
  loadPur(true); loadLib(); loadDevs();
  (await call('jobs')).forEach(onJob);
}

function showLogin(err) {
  $('#shell').hidden = true; $('#login').hidden = false;
  $('#step1').hidden = false; $('#step2').hidden = true; $('#back').hidden = true;
  $('#lbtn').textContent = 'Войти';
  $('#lmsg').textContent = err || ''; $('#lmsg').className = 'msg' + (err ? ' err' : '');
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const two = !$('#step2').hidden;
  const code = two ? $('#cd').value.trim() : '';
  if (two && !/^\d{6}$/.test(code)) { $('#lmsg').textContent = 'Введите 6 цифр'; return; }
  $('#lbtn').disabled = true; $('#lmsg').className = 'msg';
  $('#lmsg').textContent = (code ? 'Проверяю код…' : 'Проверяю пароль и вхожу…') + ' Это может занять 1–2 минуты.';
  try {
    const r = await call('auth:login', { email: $('#em').value.trim(), password: $('#pw').value, code });
    if (r.ok) { $('#pw').value = ''; $('#cd').value = ''; return init(); }
    if (r.need2fa && !code) {
      $('#step1').hidden = true; $('#step2').hidden = false; $('#back').hidden = false;
      $('#pwHint').hidden = r.checked;
      $('#lbtn').textContent = 'Подтвердить'; $('#lmsg').textContent = ''; $('#cd').focus(); return;
    }
    $('#lmsg').className = 'msg err';
    $('#lmsg').textContent = r.log || 'Не удалось войти';
  } catch (err) { $('#lmsg').className = 'msg err'; $('#lmsg').textContent = err.message; }
  finally { $('#lbtn').disabled = false; }
});
$('#back').onclick = () => { showLogin(); $('#pw').select(); };
$('#logout').onclick = async () => { await call('auth:logout'); account = null; pur = []; subs = []; showLogin(); };

function setSite(state, text) {
  const t = { idle: 'Сайт Apple — не проверен', run: 'Сайт Apple — проверяю…', ok: 'Сайт Apple — тот же аккаунт', bad: 'Сайт Apple — другой аккаунт' };
  $('#siteCheck').innerHTML = `<i class="dot ${state}"></i>${esc(text || t[state])}`;
}

// ---------- navigation ----------
$$('.nav').forEach((b) => b.onclick = () => {
  $$('.nav').forEach((x) => x.classList.toggle('active', x === b));
  $$('.view').forEach((v) => v.hidden = v.id !== 'v-' + b.dataset.view);
  if (b.dataset.view === 'search') $('#q').focus();
  if (b.dataset.view === 'library') { loadLib(); loadDevs(); }
});

// ---------- purchases ----------
let purSeq = 0;
async function loadPur(refresh) {
  const seq = ++purSeq;
  if (!pur.length && !subs.length) $('#pur').innerHTML = '<div class="empty">Загружаю покупки…</div>';
  try {
    const r = await call('purchases', { refresh });
    if (seq !== purSeq) return;
    pur = r.apps; subs = r.subs;
    if (r.warning) banner('err', r.warning);
    renderPur();
  } catch (e) { banner('err', e.message); }
}
const visible = () => {
  const f = $('#pf').value.trim().toLowerCase();
  const list = filter === 'subs' ? subs : filter === 'removed' ? pur.filter((a) => a.removed) : pur;
  return list.filter((a) => `${a.name} ${a.bundleID || ''} ${a.dev} ${a.id}`.toLowerCase().includes(f));
};
function renderPur() {
  const rm = pur.filter((a) => a.removed).length;
  $('#purStats').textContent = `${pur.length} ${plural(pur.length, 'приложение', 'приложения', 'приложений')} · ${rm} удалено из App Store · ${subs.length} ${plural(subs.length, 'подписка', 'подписки', 'подписок')}`;
  $('#cntPur').textContent = pur.length || '';
  const empty = !pur.length && !subs.length ? 'История покупок загружается с сайта Apple' : 'Ничего не найдено';
  $('#pur').innerHTML = visible().map((a, i) => (filter === 'subs' ? subCard(a) : card(a, i))).join('') || `<div class="empty">${empty}</div>`;
}
const day = (d) => d && d.slice(0, 10);
function subCard(a) {
  return `<div class="card">${icon(a)}<div class="card-body"><b>${esc(a.name)}</b><span class="sub">${esc([a.dev, day(a.date)].filter(Boolean).join(' · '))}</span></div></div>`;
}
function card(a, i, src = 'pur') {
  const meta = [a.bundleID || `ID ${a.id}`, a.version && 'v' + a.version, day(a.date), a.dev].filter(Boolean).join(' · ');
  const tags = [a.removed && '<span class="tag bad">Удалено из App Store</span>', a.note && `<span class="tag bad">${esc(a.note)}</span>`].filter(Boolean).join('');
  return `<div class="card">${icon(a)}<div class="card-body"><b>${esc(a.name)}</b><span class="sub">${esc(meta)}</span>${tags ? `<div class="tags">${tags}</div>` : ''}</div>
    <button class="icon-btn round" data-dl="${src}:${i}" aria-label="Скачать ${esc(a.name)}" title="Скачать">${DL}</button></div>`;
}
$('#pf').oninput = renderPur;
$$('.chip').forEach((c) => c.onclick = () => { filter = c.dataset.f; $$('.chip').forEach((x) => x.classList.toggle('on', x === c)); renderPur(); });
$('#refreshBtn').onclick = () => loadPur(true);
function banner(kind, text) {
  const b = $('#banner');
  b.hidden = !text; b.className = 'banner ' + kind; $('#bannerText').textContent = text || '';
}

// ---------- search ----------
let found = [];
$('#searchForm').onsubmit = async (e) => {
  e.preventDefault();
  $('#res').innerHTML = '<div class="empty">Ищу…</div>';
  const r = await call('search', $('#q').value).catch((err) => ({ apps: [], error: err.message }));
  found = r.apps;
  $('#res').innerHTML = r.error ? `<div class="empty">${esc(r.error)}</div>` : found.map((a, i) => card({ ...a, version: a.version, meta: '' }, i, 'res')).join('') || '<div class="empty">Ничего не найдено</div>';
};

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-dl]');
  if (!b) return;
  const [src, i] = b.dataset.dl.split(':');
  const a = (src === 'pur' ? visible() : found)[+i];
  b.disabled = true;
  try { await call('download', { id: Number(a.id) || 0, bundle: a.bundleID, name: a.name }); }
  catch (err) { localJob('Скачивание · ' + a.name, err.message); }
  finally { setTimeout(() => (b.disabled = false), 1500); }
});

// ---------- library & devices ----------
async function loadLib() {
  const r = await call('library');
  const total = r.items.reduce((s, x) => s + x.size, 0);
  $('#cntLib').textContent = r.items.length || '';
  $('#libStats').textContent = `${r.items.length} ${plural(r.items.length, 'файл', 'файла', 'файлов')} · ${fmtSize(total)}`;
  $('#lib').innerHTML = r.items.map((f) => {
    const title = f.name || f.file.replace(/\.ipa$/, '');
    const sub = [f.bundleID || (f.id && `ID ${f.id}`), f.version && 'v' + f.version, fmtSize(f.size)].filter(Boolean).join(' · ');
    const acc = f.account ? `<span class="acc" title="Скачано с Apple ID">Apple ID: ${esc(f.account)}</span>` : '<span class="acc">Apple ID: неизвестен</span>';
    return `<div class="item">${icon({ name: title, icon: f.icon }, 'sm')}
    <div class="card-body"><b>${esc(title)}</b><span class="mono">${esc(sub)}</span>${acc}</div>
    <button class="btn primary sm" data-inst="${esc(f.file)}">Установить</button>
    <button class="icon-btn" data-reveal="${esc(f.file)}" aria-label="Показать в папке"><svg viewBox="0 0 24 24"><path d="M3 7h6l2 2h10v10H3z"/></svg></button>
    <button class="icon-btn danger" data-del="${esc(f.file)}" aria-label="Удалить"><svg viewBox="0 0 24 24"><path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13"/></svg></button></div>`;
  }).join('')
    || '<div class="empty">Пока пусто — скачайте что-нибудь из покупок</div>';
}
async function loadDevs() {
  $('#devBox').innerHTML = '<div class="dev-empty">Ищу устройства…</div>';
  const r = await call('devices').catch((e) => ({ devices: [], error: e.message }));
  devs = r.devices;
  if (!devs.find((d) => d.udid === selDev)) selDev = devs[0]?.udid || '';
  $('#devBox').innerHTML = devs.map((d) => `<button class="dev ${d.udid === selDev ? 'sel' : ''}" data-dev="${esc(d.udid)}">
    <svg viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/></svg>
    <span><b>${esc(d.name)}</b><small>${esc(d.error || [d.ios && 'iOS ' + d.ios, d.conn === 'USB' ? 'USB' : 'Wi‑Fi (та же сеть)'].filter(Boolean).join(' · '))}</small></span><i class="dot"></i></button>`).join('')
    || `<div class="dev-empty">${esc(r.error || 'Подключите iPhone по USB, разблокируйте его и нажмите «Доверять».')}</div>`;
  $('#devBox').insertAdjacentHTML('beforeend', `<details class="dev-hint"><summary>Как подключить без провода</summary><ol>
    <li>Один раз подключите iPhone кабелем, разблокируйте и нажмите «Доверять».</li>
    <li>${WIN ? 'В «Устройствах Apple» или iTunes выберите iPhone и' : 'В Finder выберите iPhone → вкладка «Основные» →'} включите «Показывать этот iPhone, когда он подключен к Wi‑Fi».</li>
    <li>Отключите кабель. Пока iPhone и ${WIN ? 'компьютер' : 'Mac'} в одной сети, он будет здесь с пометкой «Wi‑Fi».</li></ol>
    <small>Чужие iPhone без «Доверять» не видны — так устроена защита iOS. По Wi‑Fi держите iPhone разблокированным.</small></details>`);
}
$('#devRefresh').onclick = loadDevs;
$('#openDir').onclick = () => call('reveal', {});
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-inst],[data-del],[data-reveal],[data-dev]');
  if (!t) return;
  if (t.dataset.dev) { selDev = t.dataset.dev; $$('.dev').forEach((d) => d.classList.toggle('sel', d === t)); }
  if (t.dataset.reveal) call('reveal', { file: t.dataset.reveal });
  if (t.dataset.del) { await call('delete', { file: t.dataset.del }); loadLib(); }
  if (t.dataset.inst) {
    if (!selDev) return localJob('Установка', 'Подключите iPhone по USB и нажмите «Доверять»');
    try { await call('install', { udid: selDev, file: t.dataset.inst }); } catch (err) { localJob('Установка · ' + t.dataset.inst, err.message); }
  }
});

// ---------- jobs ----------
function localJob(title, error) { onJob({ id: 'l' + Date.now(), title, status: 'error', log: error }); }
function onJob(j) {
  jobs.set(j.id, j);
  if (j.kind === 'history') {
    $('#refreshBtn').disabled = j.status === 'running';
    $('#refreshBtn').classList.toggle('spin', j.status === 'running');
    if (j.status === 'running') { banner('running', j.log || 'Собираю историю с сайта Apple…'); setSite('run'); }
    else if (j.status === 'done') { banner('ok', j.log); setSite('ok'); }
    else { banner('err', j.log); setSite(/другой Apple ID|выполнен вход в/.test(j.log) ? 'bad' : 'idle'); }
    return;
  }
  renderJobs();
}
function renderJobs() {
  const list = [...jobs.values()].filter((j) => j.kind !== 'history').reverse();
  $('#jobsPanel').hidden = !list.length;
  const st = { running: 'В процессе', done: 'Готово', error: 'Ошибка', cancelled: 'Отменено' };
  $('#jobs').innerHTML = list.map((j) => {
    const pct = j.status === 'running' ? (j.progress != null ? Math.round(j.progress * 100) : null) : 100;
    return `<div class="job ${j.status}"><div class="job-top"><span title="${esc(j.title)}">${esc(j.title)}</span>
      <span class="job-st">${j.status === 'running' && pct != null ? pct + '%' : st[j.status]}</span>
      ${j.status !== 'running' ? `<button class="job-x" data-jx="${esc(j.id)}" aria-label="Скрыть">✕</button>` : j.cancelable ? `<button class="job-cancel" data-jc="${esc(j.id)}">Отменить</button>` : ''}</div>
      <div class="bar ${pct == null ? 'ind' : ''}"><i style="width:${pct ?? 30}%"></i></div>
      ${j.log && !['done', 'cancelled'].includes(j.status) ? `<div class="job-log">${esc(j.log)}</div>` : ''}</div>`;
  }).join('');
}
document.addEventListener('click', (e) => { const c = e.target.closest('[data-jc]'); if (c) { c.disabled = true; call('cancel', c.dataset.jc); } });
document.addEventListener('click', (e) => { const x = e.target.closest('[data-jx]'); if (x) { jobs.delete(x.dataset.jx); renderJobs(); } });

window.api.on('job', onJob);
window.api.on('purchases-changed', () => loadPur(false));
window.api.on('library-changed', loadLib);
init();
