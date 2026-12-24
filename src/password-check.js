'use strict';
// ipatool cannot tell a wrong password from "2FA required". Apple's web sign-in
// can, so the password is tried there first, in a hidden window.
const { BrowserWindow, session } = require('electron');

const URL_SIGNIN = 'https://reportaproblem.apple.com/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// HTTP status of /appleauth/auth/signin/complete
function verdict(status) {
  if (status === 401) return 'wrong';
  if ([200, 409, 412].includes(status)) return 'right'; // 409: the web sign-in wants 2FA
  return 'unknown';
}

// one step of Apple's form; runs inside each frame
const step = (email, password) => `(() => {
  const visible = (el) => el && !el.disabled && el.offsetParent && el.tabIndex !== -1 && el.getAttribute('aria-hidden') !== 'true';
  const fill = (el, v) => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    for (const t of ['input', 'change']) el.dispatchEvent(new Event(t, { bubbles: true }));
  };
  const press = () => setTimeout(() => document.querySelector('#sign-in')?.click(), 300);
  const pw = document.querySelector('input#password_text_field');
  if (visible(pw)) {
    if (pw.dataset.ipaSent) return 'sent';
    pw.dataset.ipaSent = '1'; fill(pw, ${JSON.stringify(password)}); press(); return 'password';
  }
  const choose = document.querySelector('#continue-password');
  if (visible(choose)) { choose.click(); return 'choose'; }
  const name = document.querySelector('input#account_name_text_field');
  if (visible(name) && !name.dataset.ipaSent) { name.dataset.ipaSent = '1'; fill(name, ${JSON.stringify(email)}); press(); return 'email'; }
  return name ? 'wait' : '';
})()`;

async function checkPassword(email, password, log = () => {}) {
  // in-memory session: the check must not touch the saved history sign-in
  const ses = session.fromPartition(`check-${Date.now()}`);
  const hw = new BrowserWindow({ width: 1000, height: 760, show: false, webPreferences: { session: ses, contextIsolation: true, sandbox: true, backgroundThrottling: false } });
  hw.webContents.setUserAgent(hw.webContents.getUserAgent().replace(/\s*(Electron|ipa-manager|IPA Manager)\/\S+/gi, ''));
  let status = 0;
  ses.webRequest.onBeforeRequest({ urls: ['https://idmsa.apple.com/appleauth/auth*'] }, (d, done) => {
    // this follow-up request is what pushes a code to the devices; ipatool sends its own
    done({ cancel: status === 409 && /\/appleauth\/auth\/?(\?|$)/.test(d.url) });
  });
  ses.webRequest.onHeadersReceived({ urls: ['https://idmsa.apple.com/appleauth/auth/signin/complete*'] }, (d, done) => {
    status = d.statusCode; done({});
  });
  try {
    hw.loadURL(URL_SIGNIN).catch(() => {});
    let last = '';
    for (const end = Date.now() + 30_000; Date.now() < end && !status && !hw.isDestroyed(); await sleep(700)) {
      for (const f of hw.webContents.mainFrame.framesInSubtree) {
        const at = await f.executeJavaScript(step(email, password)).catch(() => '');
        if (at && at !== last) { log('password check step', at); last = at; }
      }
    }
    log('password check status', status);
    return verdict(status);
  } catch (e) {
    log('password check failed', e.message);
    return 'unknown';
  } finally {
    ses.webRequest.onBeforeRequest(null);
    ses.webRequest.onHeadersReceived(null);
    if (!hw.isDestroyed()) hw.destroy();
  }
}

module.exports = { checkPassword, verdict };
