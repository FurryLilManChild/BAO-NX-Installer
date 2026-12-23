// bao-nx-installer (2026-12-22): lib/ue3.js on the player's files: every shader of release/shader_records.json (or
// --records=<file>) read, unpacked and checked by its hash, as the page does; then lib/journal.js's records written,
// cut short and read back.
//   node test/ue3_node.mjs <game folder> [--dlc=<folder of packages>] [--records=<file>]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openJournal } from '../lib/journal.js';
import { ue3Containers, ue3Unpacker } from '../lib/ue3.js';
import createUe3LzxModule from '../wasm/ue3lzx.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const opt = (k, d) => process.argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const folder = (dir) => fs.readdirSync(dir, { recursive: true }).map(String)
  .map((p) => [p, fs.statSync(path.join(dir, p))]).filter(([, s]) => s.isFile()).map(([p, s]) => ({
    path: p.split(path.sep).join('/'), size: s.size,
    read: async (offset, length) => {
      const fd = fs.openSync(path.join(dir, p), 'r');
      const b = new Uint8Array(length);
      const n = fs.readSync(fd, b, 0, length, offset);
      fs.closeSync(fd);
      return b.subarray(0, n);
    } }));

const t0 = performance.now();
const records = JSON.parse(fs.readFileSync(opt('records', path.join(here, '..', 'release', 'shader_records.json')), 'utf8'));
const files = folder(process.argv[2]);
const dlc = opt('dlc') ? folder(opt('dlc')) : [];
const unpack = ue3Unpacker(await createUe3LzxModule());
const r = await ue3Containers({ files, dlc, records, unpack, log: console.log });
const want = records.groups.filter((g) => g.dlc === null || dlc.length).reduce((n, g) => n + g.shaders, 0);
console.log(`${r.containers.length} shaders read and checked in ${((performance.now() - t0) / 1000).toFixed(0)} s; DLC: ${r.dlc.join(', ') || 'none'}`);
if (dlc.length) assert.ok(r.containers.length >= records.count, `${records.count} wanted`);
else assert.equal(r.containers.length, want);
// a second run that has them all reads nothing
const again = await ue3Containers({ files: files.map((f) => ({ ...f, read: () => { throw new Error('read again'); } })),
                                    records: { ...records, groups: records.groups.slice(0, 1) }, unpack, done: r.wanted });
assert.equal(again.containers.length, 0);

// the journal
let data = new Uint8Array(0);
const file = () => ({
  size: () => data.length, read: (o, n) => data.slice(o, o + n), flush() {}, close() {},
  truncate: (n) => { data = data.slice(0, n); },
  write: (o, b) => { const d = new Uint8Array(Math.max(data.length, o + b.length)); d.set(data); d.set(b, o); data = d; },
});
const rec = (i, variants) => ({ sha: `s${i}`, name: `ps_${i}`, size: 100 + i, mask: Uint32Array.of(1, 2, 3, 4, 5, 6, 7, 2 ** 31),
  numbers: { hash: 0xfedcba9876543210n + BigInt(i), literals: [[1, 2]] }, frame: Uint8Array.of(i, i + 1), variants });
const a = rec(1, [[0xffffffffffffffffn, Uint8Array.of(9, 8, 7)], [5n, Uint8Array.of(6)]]), b = rec(2, null), c = rec(3, []);
let j = openJournal(file());
j.add(a); j.add(b);
const whole = data.length;
j.add(c);
data = data.slice(0, data.length - 1);  // the tab closed while the third was written
j = openJournal(file());
assert.deepEqual(j.records, [a, b]);
assert.equal(data.length, whole);
j.add(c);
assert.deepEqual(openJournal(file()).records, [a, b, c]);
console.log('the journal: ok');
