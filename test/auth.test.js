'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loginResult } = require('../src/auth');

const line = (o) => JSON.stringify(o) + '\n';
const preparing = line({ level: 'info', message: 'preparing authentication; the first login may take a few minutes' });
const ask2fa = preparing + line({ level: 'info', message: '2FA code is required; run the command again and supply a code using the `--auth-code` flag' });

test('success needs an explicit success line', () => {
  assert.equal(loginResult({ code: 0, out: preparing, json: { success: true } }, '').ok, true);
});
test('exit code 0 with a 2FA request is not a success', () => {
  const r = loginResult({ code: 0, out: ask2fa, json: { message: '2FA code is required' } }, '');
  assert.deepEqual([r.ok, r.need2fa], [false, true]);
});
test('other errors do not open the 2FA step', () => {
  for (const error of ['account is disabled', 'Your Apple ID or password was entered incorrectly.', 'apple rate limited authentication; try again later']) {
    const r = loginResult({ code: 1, out: preparing + line({ level: 'error', error }), json: { level: 'error', error } }, '');
    assert.deepEqual([r.ok, r.need2fa], [false, false], error);
    assert.ok(r.log.includes(error));
  }
});
test('a rejected code may also mean a wrong password', () => {
  const error = 'apple did not complete verification; try a fresh 2FA code';
  const r = loginResult({ code: 1, out: line({ level: 'error', error }), json: { level: 'error', error } }, '123456');
  assert.equal(r.need2fa, false);
  assert.match(r.log, /пароль или код/);
});

test('only a 401 from Apple means a wrong password', () => {
  const { verdict } = require('../src/password-check');
  assert.deepEqual([401, 200, 409, 412, 403, 503, 0].map(verdict), ['wrong', 'right', 'right', 'right', 'unknown', 'unknown', 'unknown']);
});
