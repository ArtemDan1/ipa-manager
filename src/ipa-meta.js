'use strict';
// name/bundle from iTunesMetadata.plist inside the IPA (works for apps removed from App Store)
const zlib = require('zlib');
const yauzl = require('yauzl');
const bplist = require('bplist-parser');
const plist = require('plist');

const MAX = 8 << 20;

// resolves with the first entry matching `match`, and the total unpacked size
function readEntry(file, match) {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(err);
      let data = null; let unpacked = 0;
      zip.on('error', reject);
      zip.on('end', () => resolve({ data, unpacked }));
      zip.on('entry', (entry) => {
        unpacked += entry.uncompressedSize;
        if (data || !match(entry.fileName) || entry.uncompressedSize > MAX) return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => {
          if (e) { zip.close(); return reject(e); }
          const chunks = [];
          stream.on('data', (c) => chunks.push(c));
          stream.on('error', reject);
          stream.on('end', () => { data = Buffer.concat(chunks); zip.readEntry(); });
        });
      });
      zip.readEntry();
    });
  });
}

const parse = (buf) => (buf.subarray(0, 6).toString() === 'bplist' ? bplist.parseBuffer(buf)[0] : plist.parse(buf.toString('utf8')));

// what the app requires of a device
async function ipaInfo(file) {
  try {
    const { data, unpacked } = await readEntry(file, (n) => /^Payload\/[^/]+\.app\/Info\.plist$/.test(n));
    const d = data?.length ? parse(data) : {};
    return { families: (d.UIDeviceFamily || []).map(Number), minOS: String(d.MinimumOSVersion || ''), unpacked };
  } catch { return null; }
}

// unpacks everything in memory and compares checksums
function verifyIpa(file) {
  return new Promise((resolve) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err) return resolve(false);
      const fail = () => { zip.close(); resolve(false); };
      zip.on('error', fail);
      zip.on('end', () => resolve(true));
      zip.on('entry', (entry) => {
        zip.openReadStream(entry, (e, stream) => {
          if (e) return fail();
          let crc = 0;
          stream.on('data', (c) => { crc = zlib.crc32(c, crc); });
          stream.on('error', fail);
          stream.on('end', () => (crc === entry.crc32 ? zip.readEntry() : fail()));
        });
      });
      zip.readEntry();
    });
  });
}

async function ipaMeta(file) {
  try {
    const { data: buf } = await readEntry(file, (n) => n === 'iTunesMetadata.plist');
    if (!buf?.length) return null;
    const d = parse(buf);
    return { name: d.itemName || '', bundleID: d.softwareVersionBundleId || '', icon: d.artworkURL || '' };
  } catch { return null; }
}

module.exports = { ipaMeta, ipaInfo, verifyIpa };
