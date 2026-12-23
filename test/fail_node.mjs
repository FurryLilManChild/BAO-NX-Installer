// bao-nx-installer (2026-12-22): what goes wrong for a player: a worker that dies, a bad shader, a bad variant, a full disk.
//   node test/fail_node.mjs
import assert from 'node:assert/strict';
import { makeShaders } from '../lib/build.js';
import { openJournal } from '../lib/journal.js';
import { glslMaker, uamCompile, workerPool } from '../lib/pool.js';

// workers in this thread: answer(message) gives the reply, or 'die'
const fake = (n, answer) => Array.from({ length: n }, (_, i) => {
  let say, dead, gone = false;
  return { onMessage: (cb) => { say = cb; }, onDeath: (cb) => { dead = cb; },
           post: (m) => setTimeout(() => {
             if (gone) return;
             const r = answer(m, i);
             if (r === 'die') { gone = true; dead('it stopped'); } else say({ id: m.id, ...r });
           }, 1) };
});
const glslOf = (m) => ({ glsl: new TextEncoder().encode(`// ${m.name}\n`) });
{ // one of three workers dies: every job is still answered
  let died = false;
  const glsl = glslMaker(workerPool(fake(3, (m, i) => (i === 1 && !died ? (died = true, 'die') : glslOf(m)))));
  assert.equal((await Promise.all(Array.from({ length: 30 }, (_, k) => glsl(`s${k}`, 'x')))).length, 30);
  assert.ok(died);
}
{ // all die: an error, not a wait for ever
  const glsl = glslMaker(workerPool(fake(2, () => 'die')));
  await assert.rejects(glsl('a', 'x'), (e) => e.dead === true);
  await assert.rejects(glsl('b', 'x'), (e) => e.dead === true);
}
console.log('dead workers: ok');

const files = new Map();
const tr = { FS: { writeFile: (p, b) => files.set(p, b), mkdir() {}, rmdir() {}, unlink: (p) => files.delete(p),
                   readdir: (d) => [...files.keys()].filter((p) => p.startsWith(`${d}/`)).map((p) => p.slice(d.length + 1)),
                   readFile: (p) => files.get(p) },
             callMain: ([a, b]) => { for (const [p, c] of [...files]) if (p.startsWith(`${a}/`)) {
               const name = `ps_${new TextDecoder().decode(c)}`;
               files.set(`${b}/${name}.hlsl`, 'x');
               files.set(`${b}/${name}.txt`, `source ${p.slice(a.length + 1).replace('.bin', '')}\nhash 0x1\nmemExportConstants${' 0x0'.repeat(8)}\nfloatConstants${' 0x0'.repeat(8)}\n`);
             } } };
const make = async (count, glslAnswer, uamAnswer, extra = {}) => makeShaders({
  containers: Array.from({ length: count }, (_, k) => ({ sha: `h${k}`, bytes: new TextEncoder().encode(String(k).padStart(16, '0')) })),
  tr, shaderCommon: new Uint8Array(1), glsl: glslMaker(workerPool(fake(2, glslAnswer))),
  compile: uamCompile(workerPool(fake(2, uamAnswer))), packer: { compress: (b) => b }, glslThreads: 2,
  variants: Array.from({ length: count }, (_, k) => ({ stem: `ps_${String(k).padStart(16, '0')}`, pairs: [] })), ...extra });
const fine = () => ({ dksh: new Uint8Array(4) });
{
  const r = await make(150, glslOf, fine);
  assert.deepEqual([r.shaders.length, r.failed, r.leftOut.length, r.skipped, r.cache.size], [150, 0, 0, 0, 150]);
}
{ // one shader that always fails is left out, the rest is whole
  const r = await make(150, (m) => (m.name.endsWith('0007') ? { error: 'bad' } : glslOf(m)), fine);
  assert.deepEqual([r.shaders.length, r.failed, r.leftOut], [149, 0, ['ps_0000000000000007']]);
}
{ // one that fails once is made at the second try
  let once = true;
  const r = await make(20, (m) => (once && m.name.endsWith('0007') ? (once = false, { error: 'bad' }) : glslOf(m)), fine);
  assert.deepEqual([r.shaders.length, r.leftOut.length], [20, 0]);
}
{ // many failing: an error
  const r = await make(150, () => ({ error: 'bad' }), fine);
  assert.ok(r.failed > 20);
}
{ // variants that fail are left to the console
  const r = await make(20, glslOf, (m) => (m.text.includes('0007') ? { error: 'no' } : fine()));
  assert.deepEqual([r.shaders.length, r.failed, r.skipped, r.cache.size], [20, 0, 1, 19]);
}
{ // every compiler dead: an error, not a package without variants
  const r = await make(20, glslOf, () => 'die');
  assert.ok(r.failed > 0);
}
console.log('bad shaders and variants: ok');

{ // the disk fills up: add throws once, then is quiet; what was kept is read again
  let data = new Uint8Array(0), room = 400;
  const file = { size: () => data.length, read: (o, l) => data.slice(o, o + l), flush() {}, close() {},
    truncate: (l) => { data = data.slice(0, l); },
    write: (o, b) => { if (o + b.length > room) throw new Error('disk full');
                       const d = new Uint8Array(o + b.length); d.set(data); d.set(b, o); data = d; } };
  const j = openJournal(file);
  const rec = (k) => ({ sha: `h${k}`, name: `ps_${k}`, numbers: { hash: 1n }, size: 9, mask: new Uint32Array(8), frame: new Uint8Array(20), variants: null });
  let threw = 0, k = 0;
  for (; k < 10; ++k) try { j.add(rec(k)); } catch { threw++; }
  assert.equal(threw, 1);
  const again = openJournal(file).records;
  assert.ok(again.length > 0 && again.length < 10);
  assert.equal(again[0].name, 'ps_0');
}
console.log('a full disk: ok');
