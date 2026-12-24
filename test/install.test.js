'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Writable } = require('stream');
const ZipStream = require('zip-stream').default || require('zip-stream');
const plist = require('plist');
const { installIpa, compatibility, installError } = require('../src/install');
const { verifyIpa } = require('../src/ipa-meta');

async function makeIpa(info) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ipa-')), 'a.ipa');
  await new Promise((resolve, reject) => {
    const zip = new ZipStream();
    zip.pipe(fs.createWriteStream(file)).on('finish', resolve).on('error', reject);
    zip.entry(plist.build(info), { name: 'Payload/A.app/Info.plist' }, (e) => (e ? reject(e) : zip.finish()));
  });
  return file;
}

function fakeIphone({ ios = '17.0', free = 1e9, remoteSize, installFails } = {}) {
  const log = []; let written = 0;
  return {
    log,
    utilities: {
      getDeviceInfo: async () => ({ DeviceClass: 'iPhone', ProductVersion: ios }),
      startLockdownSession: async () => ({ getValue: async () => free, close() {} }),
    },
    services: {
      startAfcService: async () => ({
        createDirectory: async () => {},
        createWriteStream: async () => new Writable({
          write(c, _e, next) { written += c.length; next(); },
          destroy(err, done) { setTimeout(() => { log.push('file closed'); done(err); }, 20); },
        }),
        getFileInfo: async () => ({ size: remoteSize ?? written }),
        deleteDirectory: async () => log.push('copy removed'),
        close: () => log.push('afc closed'),
      }),
      startInstallationProxyService: async () => ({
        installApplication: async () => {
          log.push('install');
          if (installFails) throw new Error(`Unexpected data: ${JSON.stringify({ Error: installFails, ErrorDescription: 'x' })}`);
          return [{ Status: 'Complete' }];
        },
        close() {},
      }),
    },
  };
}
const run = (device, local) => installIpa({ ios: device, udid: 'u', local, update: () => {} });

test('the file is closed on the iPhone before installing, and removed after', async () => {
  const d = fakeIphone();
  await run(d, await makeIpa({ UIDeviceFamily: [1] }));
  assert.deepEqual(d.log.filter((x) => x !== 'afc closed'), ['file closed', 'install', 'copy removed']);
});
test('an incompatible app is refused before anything is copied', async () => {
  for (const [info, text] of [[{ UIDeviceFamily: [2] }, /только для iPad/], [{ UIDeviceFamily: [1], MinimumOSVersion: '18.0' }, /нужна iOS 18\.0/]]) {
    const d = fakeIphone();
    await assert.rejects(run(d, await makeIpa(info)), text);
    assert.deepEqual(d.log, []);
  }
});
test('too little space and a truncated copy are reported', async () => {
  const ipa = await makeIpa({ UIDeviceFamily: [1] });
  await assert.rejects(run(fakeIphone({ free: 10 }), ipa), /не хватает места/i);
  const d = fakeIphone({ remoteSize: 1 });
  await assert.rejects(run(d, ipa), /не полностью/);
  assert.ok(!d.log.includes('install') && d.log.includes('copy removed'));
});
test('a failed extraction says whether the IPA itself is broken', async () => {
  const ipa = await makeIpa({ UIDeviceFamily: [1], Padding: 'x'.repeat(2000) });
  await assert.rejects(run(fakeIphone({ installFails: 'PackageExtractionFailed' }), ipa), /IPA на компьютере цел/);
  const bytes = fs.readFileSync(ipa); bytes[60] ^= 0xff; fs.writeFileSync(ipa, bytes);
  assert.equal(await verifyIpa(ipa), false);
});
test('versions compare by numbers, unknown data does not block', () => {
  const phone = { DeviceClass: 'iPhone', ProductVersion: '9.3' };
  assert.match(compatibility({ minOS: '10.0', families: [] }, phone), /10\.0/);
  assert.equal(compatibility({ minOS: '9.3', families: [1, 2] }, phone), '');
  assert.equal(compatibility(null, phone), '');
  assert.equal(compatibility({ families: [2] }, { DeviceClass: 'iPad' }), '');
});
test('installd errors are translated', () => {
  const e = (code) => installError(`Unexpected data: ${JSON.stringify({ Error: code, ErrorDescription: 'why' })}`);
  assert.match(e('DeviceFamilyNotSupported'), /не поддерживает это устройство/);
  assert.match(e('DeviceOSVersionTooLow'), /более новая iOS/);
  assert.equal(e('SomethingElse'), 'SomethingElse: why');
  assert.equal(installError('socket hang up'), 'socket hang up');
});
