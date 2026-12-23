// bao-nx-installer (2026-12-22): the page's shader step (lib/build.js) on a sample of the player's shaders: made, stopped
// half way, gone on with from the journal, packed; every frame unpacked again and, with --native=<bao-nx's
// out/deko3d_shaders/glsl_opt>, compared with the native build's GLSL.
//   node test/shaders_node.mjs <game folder> [--dlc=<folder>] [--count=60] [--threads=3] [--variants=<deko3d_prepare.txt>]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { makeDictionaries, makeShaders } from '../lib/build.js';
import { openJournal } from '../lib/journal.js';
import { writeInstalledPackage } from '../lib/package.js';
import { glslMaker, uamCompile, workerPool } from '../lib/pool.js';
import { ue3Containers, ue3Unpacker } from '../lib/ue3.js';
import { parseVariants, writeCache } from '../lib/variants.js';
import { zstdPacker } from '../lib/zstd.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const rel = (...p) => path.join(here, '..', ...p);
const opt = (k, d) => process.argv.find((x) => x.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const load = async (n) => (await import(`../wasm/${n}.mjs`)).default({ print() {}, printErr() {} });
const t0 = performance.now();
const say = (t) => console.log(`[${((performance.now() - t0) / 1000).toFixed(1)} s] ${t}`);

const records = JSON.parse(fs.readFileSync(opt('records', rel('release', 'shader_records.json')), 'utf8'));
// a sample: every nth container of the disc's
const count = Number(opt('count', 60));
const game = records.groups.find((g) => g.dlc === null);
const step = Math.floor(game.shaders / count);
let n = 0;
const files = [];
for (const f of game.files) {
  const runs = f.runs.map(([o, b, s, c]) => {
    const some = [];
    for (let i = 0; i < c.length; i += 3) if (n++ % step === 0) some.push(c[i], c[i + 1], c[i + 2]);
    return [o, b, s, some];
  }).filter((r) => r[3].length);
  if (runs.length) files.push({ ...f, runs });
}
const disc = files.map((f) => ({ path: f.path, size: f.size, read: async (o, l) => {
  const fd = fs.openSync(path.join(process.argv[2], f.path), 'r');
  const b = new Uint8Array(l);
  fs.readSync(fd, b, 0, l, o);
  fs.closeSync(fd);
  return b;
} }));
const { containers } = await ue3Containers({ files: disc, records: { groups: [{ ...game, files }] },
                                             unpack: ue3Unpacker(await load('ue3lzx')) });
say(`${containers.length} containers`);
const pool = async (script, k) => {
  const ws = await Promise.all(Array.from({ length: k }, async () => {
    const w = new Worker(path.join(here, script));
    await new Promise((ok, bad) => { w.once('message', ok); w.once('error', bad); });
    return w;
  }));
  return { run: workerPool(ws.map((w) => ({ post: (m, t) => w.postMessage(m, t), onMessage: (cb) => w.on('message', cb) }))),
           stop: () => ws.forEach((w) => w.terminate()) };
};
const threads = Number(opt('threads', 3));
const glslPool = await pool('glsl_worker_node.mjs', threads), uamPool = await pool('uam_worker_node.mjs', 1);
const glsl = glslMaker(glslPool.run), compile = uamCompile(uamPool.run);
say('workers ready');
const tr = await load('renut_hlsl');
const shaderCommon = new Uint8Array(fs.readFileSync(rel('release', 'shader_common.h')));
const dicts = await makeDictionaries({ containers: containers.slice(0, 12), tr, shaderCommon, glsl, compile });
say(`dictionaries: ${dicts.glsl.length} and ${dicts.dksh.length} bytes`);
const packer = zstdPacker(await load('zstd'), dicts.glsl);
await compile.setPack(dicts.dksh, 12);
let data = new Uint8Array(0);
const file = () => ({ size: () => data.length, read: (o, l) => data.slice(o, o + l), flush() {}, close() {},
  truncate: (l) => { data = data.slice(0, l); },
  write: (o, b) => { const d = new Uint8Array(o + b.length); d.set(data); d.set(b, o); data = d; } });
let journal = openJournal(file());
journal.add({ dict: 'glsl', bytes: dicts.glsl });
const texts = new Map();
const variants = opt('variants') ? parseVariants(fs.readFileSync(opt('variants'), 'utf8')) : [];
const common = { tr, shaderCommon, glsl, compile, packer, variants, glslThreads: threads, onShader: (k, b) => texts.set(k, b) };
const half = containers.length >> 1;
const t1 = performance.now();
let shown = 0;
const mem = (f) => { if (f - shown >= 0.24) { shown = f; say(`${Math.round(f * 100)} %: ${Math.round(process.memoryUsage().rss / 1e6)} MB`); } };
const first = await makeShaders({ ...common, containers: containers.slice(0, half), add: (r) => journal.add(r) });
assert.deepEqual(first.errors, []);
journal = openJournal(file());  // the tab closed and opened again
assert.deepEqual(journal.records[0], { dict: 'glsl', bytes: dicts.glsl });
const made = journal.records.filter((r) => !r.dict);
assert.equal(made.length, half);
const all = await makeShaders({ ...common, containers: containers.slice(half), made, add: (r) => journal.add(r), progress: mem });
assert.deepEqual(all.errors, []);
assert.equal(all.shaders.length, containers.length);
const each = (performance.now() - t1) * threads / containers.length / 1000;
say(`${all.shaders.length} shaders, ${all.cache.size} variants: ${each.toFixed(2)} s of one thread a shader`);
for (const s of all.shaders) {
  const back = zlib.zstdDecompressSync(s.frame, { dictionary: dicts.glsl });
  assert.ok(Buffer.from(texts.get(s.name)).equals(back), s.name);
}
const pkg = writeInstalledPackage(all.shaders, packer);
const whole = writeInstalledPackage(all.shaders.map((s) => ({ name: s.name, numbers: s.numbers,
  glsl: new TextDecoder().decode(texts.get(s.name)) })), packer);
assert.ok(Buffer.from(pkg).equals(Buffer.from(whole)), 'the package made a shader at a time is the one made at once');
assert.equal(writeCache(all.cache, dicts.dksh)[4], 2);
say('frames, package and journal: ok');
say(`memory of this program and its workers: ${Math.round(process.memoryUsage().rss / 1e6)} MB`);
if (opt('out')) fs.writeFileSync(opt('out'), pkg);
if (opt('native')) {
  let same = 0, other = [], none = 0;
  for (const [k, b] of texts) {
    const p = path.join(opt('native'), `${k}.glsl`);
    if (!fs.existsSync(p)) none++;
    else if (Buffer.from(b).equals(Buffer.from(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')))) same++;
    else other.push(k);
  }
  say(`the native build's GLSL: ${same} the same, ${other.length} not (${other.slice(0, 4)}), ${none} not there`);
  if (opt('keep')) for (const k of other) fs.writeFileSync(path.join(opt('keep'), `${k}.glsl`), texts.get(k));
}
glslPool.stop();
uamPool.stop();
