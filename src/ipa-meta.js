'use strict';
// name/bundle from iTunesMetadata.plist inside the IPA (works for apps removed from App Store)
const yauzl = require('yauzl');
const bplist = require('bplist-parser');
const plist = require('plist');

const MAX = 8 << 20;

function readEntry(file, name) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      zip.on('error', reject);
      zip.on('end', () => resolve(null));
      zip.on('entry', (entry) => {
        if (entry.fileName !== name) return zip.readEntry();
        if (entry.uncompressedSize > MAX) { zip.close(); return resolve(null); }
        zip.openReadStream(entry, (e, stream) => {
          if (e) { zip.close(); return reject(e); }
          const chunks = [];
          stream.on('data', (c) => chunks.push(c));
          stream.on('error', reject);
          stream.on('end', () => { zip.close(); resolve(Buffer.concat(chunks)); });
        });
      });
      zip.readEntry();
    });
  });
}

async function ipaMeta(file) {
  try {
    const buf = await readEntry(file, 'iTunesMetadata.plist');
    if (!buf?.length) return null;
    const d = buf.subarray(0, 6).toString() === 'bplist' ? bplist.parseBuffer(buf)[0] : plist.parse(buf.toString('utf8'));
    return { name: d.itemName || '', bundleID: d.softwareVersionBundleId || '', icon: d.artworkURL || '' };
  } catch { return null; }
}

module.exports = { ipaMeta };
