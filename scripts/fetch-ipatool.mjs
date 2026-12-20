// Downloads the pinned ipatool release into resources/bin (universal binary via lipo).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERSION = '2.8.1';
const out = path.resolve('resources/bin/ipatool');
if (fs.existsSync(out) && !process.argv.includes('--force')) { console.log('ipatool already present'); process.exit(0); }
fs.mkdirSync(path.dirname(out), { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ipatool-'));
const bins = [];
for (const arch of ['arm64', 'amd64']) {
  const name = `ipatool-${VERSION}-macos-${arch}.tar.gz`;
  const base = `https://github.com/majd/ipatool/releases/download/v${VERSION}/${name}`;
  const [tar, sum] = await Promise.all([base, base + '.sha256sum'].map(async (u) => {
    const r = await fetch(u); if (!r.ok) throw new Error(`${u}: ${r.status}`); return Buffer.from(await r.arrayBuffer());
  }));
  const expected = sum.toString().trim().split(/\s+/)[0];
  if (createHash('sha256').update(tar).digest('hex') !== expected) throw new Error(`checksum mismatch: ${name}`);
  const dir = path.join(tmp, arch); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, name), tar);
  execFileSync('tar', ['-xzf', name], { cwd: dir });
  const bin = fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).find((f) => /ipatool[^/]*$/.test(f) && !f.endsWith('.gz') && fs.statSync(f).isFile());
  bins.push(bin);
}
execFileSync('lipo', ['-create', ...bins, '-output', out]);
fs.chmodSync(out, 0o755);
console.log('ipatool', VERSION, '->', out);
