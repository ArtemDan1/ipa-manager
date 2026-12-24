'use strict';
// Parses the JSON that reportaproblem.apple.com loads for its purchase list.
// `mediaType` is a label in the account's language ("Приложение для iOS", "приложение"),
// sometimes a code. Only what is recognised as something else is left out, so an
// unfamiliar label still shows up as an app.
const SUBSCRIPTION = /подписк|subscription/i;
const NOT_APP = /встроен|in[-‑ ]?app|add_on|mac|music|музык|песн|song|альбом|album|movie|фильм|book|книг|\btv\b|сериал|video|видео|ringtone|рингтон|podcast|подкаст|playlist|плейлист/i;

function categorize(kind = '', sub = false) {
  if (sub || SUBSCRIPTION.test(kind)) return 'sub';
  return NOT_APP.test(kind) ? 'other' : 'app';
}

function artwork(line) {
  const url = [line.artworkURL, line.artworkUrl, ...Object.values(line.localizedContent || {})]
    .find((v) => typeof v === 'string' && v.startsWith('http') && v.includes('mzstatic')) || '';
  return url.replace('{w}', '120').replace('{h}', '120').replace('{c}', 'bb').replace('-{q}', '').replace('{q}', '').replace('{f}', 'png');
}

// purchases are nested at different depths: find every object carrying `plis`
function eachLine(obj, fn) {
  if (!obj || typeof obj !== 'object') return;
  if (obj.plis && typeof obj.plis === 'object') {
    for (const line of Object.values(obj.plis)) fn(line, obj);
    return;
  }
  for (const v of Object.values(obj)) eachLine(v, fn);
}

function createHistory() {
  const lines = new Map(); const types = new Map(); const asked = new Set();
  const typeOf = (l) => types.get(l.itemId) || l.kind;
  return {
    addSearch(data) {
      eachLine(data, (line, purchase) => {
        const c = line.localizedContent || {};
        const id = String(line.adamId ?? '');
        const name = c.nameForDisplay || line.title || line.name;
        if (!/^\d+$/.test(id) || typeof name !== 'string') return;
        const itemId = String(line.itemId ?? id);
        lines.set(itemId, {
          itemId, id, name, detail: c.detailForDisplay || line.detailForDisplay || '', icon: artwork(line),
          kind: String(c.mediaType || line.mediaType || ''), sub: !!line.subscriptionInfo,
          date: String(line.purchaseDate || purchase.purchaseDate || line.pliDate || ''), dsid: String(line.dsid || purchase.dsid || ''),
        });
      });
    },
    // response of /api/purchase/extended/?fields=mediaType
    addTypes(data) {
      for (const x of Array.isArray(data) ? data : []) if (x?.itemId && x.mediaType) types.set(String(x.itemId), String(x.mediaType));
    },
    // lines whose type still has to be requested; each is returned only once
    unknown() {
      const byDsid = new Map();
      for (const l of lines.values()) {
        if (l.sub || typeOf(l) || asked.has(l.itemId) || !/^\d+$/.test(l.itemId)) continue;
        asked.add(l.itemId);
        if (!byDsid.has(l.dsid)) byDsid.set(l.dsid, []);
        byDsid.get(l.dsid).push(l.itemId);
      }
      return [...byDsid].map(([dsid, ids]) => ({ dsid, ids }));
    },
    // one record per adamId, newest purchase first
    records({ classified = false } = {}) {
      const out = {};
      for (const l of [...lines.values()].sort((a, b) => b.date.localeCompare(a.date))) {
        const kind = typeOf(l) || '';
        if (classified && !kind && !l.sub) continue;
        const category = categorize(kind, l.sub);
        const prev = out[l.id];
        if (prev) { prev.icon ||= l.icon; continue; }
        out[l.id] = { id: Number(l.id), name: l.name, detail: l.detail, icon: l.icon, kind, category, date: l.date };
      }
      return out;
    },
  };
}

module.exports = { createHistory, categorize };
