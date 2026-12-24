'use strict';
// Turns the output of `ipatool auth login` into what the sign-in form needs.
const messages = (out) => out.split('\n').map((l) => {
  try { const d = JSON.parse(l); return d.error || d.message || ''; } catch { return l.trim(); }
}).filter(Boolean).join('\n').slice(-600);

// Apple answers a wrong password and "2FA required" identically, so need2fa only
// means "one of the two". The form has to say so.
function loginResult({ code, out, json }, authCode) {
  const ok = code === 0 && json?.success === true;
  const need2fa = !ok && !authCode && /2FA code is required|auth code is required/i.test(out);
  let log = messages(out);
  if (!ok && authCode && /did not complete verification|BadLogin/i.test(out)) log = 'Apple не приняла вход: неверный пароль или код. Проверьте пароль и запросите новый код.';
  return { ok, need2fa, log };
}

module.exports = { loginResult, messages };
