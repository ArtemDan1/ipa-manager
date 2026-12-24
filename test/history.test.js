'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHistory } = require('../src/history');

// shape taken from reportaproblem.apple.com's own front-end
const pli = (itemId, adamId, name, extra = {}) => ({ itemId, adamId, localizedContent: { nameForDisplay: name, detailForDisplay: 'Dev' }, ...extra });
const search = (...plis) => ({ purchases: [{ dsid: '42', purchaseDate: '2026-01-02T00:00:00Z', plis }] });

test('splits apps, subscriptions and everything else', () => {
  const h = createHistory();
  h.addSearch(search(pli('1', '100', 'App'), pli('2', '200', 'Game'), pli('3', '300', 'Sub', { subscriptionInfo: { subscriptionId: 's' } }), pli('4', '400', 'Coins'), pli('5', '500', 'Plan')));
  h.addTypes([{ itemId: '1', mediaType: 'MOBILE_APPS' }, { itemId: '2', mediaType: 'GAMES' }, { itemId: '4', mediaType: 'ADD_ON' }, { itemId: '5', mediaType: 'SUBSCRIPTIONS' }]);
  const r = h.records();
  assert.deepEqual(Object.fromEntries(Object.values(r).map((x) => [x.name, x.category])), { App: 'app', Game: 'app', Sub: 'sub', Coins: 'other', Plan: 'sub' });
  assert.equal(r['100'].date, '2026-01-02T00:00:00Z');
  assert.equal(r['100'].detail, 'Dev');
});
test('lines of unknown type are asked about once, grouped by dsid', () => {
  const h = createHistory();
  h.addSearch(search(pli('1', '100', 'A'), pli('2', '200', 'B', { localizedContent: { nameForDisplay: 'B', mediaType: 'MOBILE_APPS' } }), pli('3', '300', 'S', { subscriptionInfo: {} })));
  assert.deepEqual(h.unknown(), [{ dsid: '42', ids: ['1'] }]);
  assert.deepEqual(h.unknown(), []);
});
test('partial result holds only classified records, final keeps the rest as apps', () => {
  const h = createHistory();
  h.addSearch(search(pli('1', '100', 'A')));
  assert.deepEqual(h.records({ classified: true }), {});
  assert.equal(h.records()['100'].category, 'app');
});
test('a repeated purchase keeps the newest date and fills the artwork', () => {
  const h = createHistory();
  h.addSearch(search(pli('1', '100', 'A', { artworkURL: 'https://is1.mzstatic.com/x/{w}x{h}{c}.{f}' })));
  h.addSearch({ purchases: [{ dsid: '42', purchaseDate: '2025-01-01T00:00:00Z', plis: [pli('9', '100', 'A')] }] });
  const a = h.records()['100'];
  assert.equal(a.date, '2026-01-02T00:00:00Z');
  assert.equal(a.icon, 'https://is1.mzstatic.com/x/120x120bb.png');
});

test('media types are labels in the account language', () => {
  const { categorize } = require('../src/history');
  for (const k of ['Приложение для iOS', 'приложение', 'Приложение', 'iOS App', 'Game', 'MOBILE_APPS', '', 'some new label']) assert.equal(categorize(k), 'app', k);
  for (const k of ['Повторная подписка', 'Возобновление подписки', 'Subscription Renewal', 'SUBSCRIPTIONS']) assert.equal(categorize(k), 'sub', k);
  for (const k of ['Встроенная покупка', 'In-App Purchase', 'Приложение для Mac', 'Mac App', 'Фильм', 'Книга', 'Музыка', 'ADD_ON']) assert.equal(categorize(k), 'other', k);
});
