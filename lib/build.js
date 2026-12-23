// renut_nx_ultimate_installer (from kameo-nx-installer's, banjo-nx-installer's): the game shaders from the player's
// files, as the ultimate base's native build makes them (its tools/switch_shaders.ps1), for an NRO that carries none:
//   1. lib/sources.js finds the containers (default.xex and the records of release/manifest.json);
//   2. the translator (wasm/renut_hlsl) writes each one's HLSL and the numbers of the NRO's shader table;
//   3. renut_early_alpha.py rewrites the pixel shaders (in Pyodide, as the native build's first run);
//   4. DXC, SPIRV-Cross, deko3d_glsl.py and deko3d_glsl_opt.py turn the HLSL into uam's GLSL (lib/chain.js);
//   5. lib/package.js writes deko3d_glsl.bin (version 2), and the variants of release/variants.txt and variants_more.txt (plus each shader as
//      it is, the console's fallback while a variant compiles) are compiled by uam (lib/uam.js) into the console's
//      DKSH cache, deko3d_shaders.bin (lib/variants.js).
// Used by lib/install.js (the page's worker and test/full_node.mjs alike).
import { boolMask, parseNumbers, writeInstalledPackage } from './package.js';
import { declaredPairsOf, fnv1a64, specDefaults, variantText, writeCache } from './variants.js';

const BATCH = 400;  // containers translated at a time: the HLSL of all of them is about 200 MB

// containers -> [{ name, glsl (UTF-8 bytes), numbers }]. tr: the translator (Emscripten module; fast, so one here),
// shaderCommon: its shader_common.h (bytes), glsl(name, hlsl) -> Promise<UTF-8 GLSL>: steps 3-4 on a pool of workers
// (lib/glsl_job.js, about 0.9 s a shader each).
export async function makeGlsl(containers, tr, glsl, shaderCommon, log, progress, onError) {
  const shaders = [];
  let failed = 0, done = 0;
  tr.FS.writeFile('/shader_common.h', shaderCommon);
  for (let b = 0; b * BATCH < containers.length; ++b) {
    const batch = containers.slice(b * BATCH, (b + 1) * BATCH);
    const inDir = `/in${b}`, outDir = `/out${b}`;
    tr.FS.mkdir(inDir);
    batch.forEach((c, i) => tr.FS.writeFile(`${inDir}/${i}.bin`, c));
    tr.callMain([inDir, outDir, '/shader_common.h']);
    const names = tr.FS.readdir(outDir).filter((f) => f.endsWith('.hlsl')).map((f) => f.slice(0, -5)).sort();
    if (names.length !== batch.length) {
      failed += batch.length - names.length;
      onError?.(`translator: ${batch.length - names.length} of ${batch.length} not translated`);
    }
    const jobs = names.map((n) => {
      const hlsl = tr.FS.readFile(`${outDir}/${n}.hlsl`, { encoding: 'utf8' });
      const numbers = parseNumbers(tr.FS.readFile(`${outDir}/${n}.txt`, { encoding: 'utf8' }));
      tr.FS.unlink(`${outDir}/${n}.hlsl`);
      tr.FS.unlink(`${outDir}/${n}.txt`);
      return glsl(n, hlsl).then(
        (bytes) => shaders.push({ name: n, glsl: bytes, numbers }),
        (e) => { failed++; onError?.(`${n}: ${e.message}`); },
      ).finally(() => progress?.(++done / containers.length));
    });
    batch.forEach((_, i) => tr.FS.unlink(`${inDir}/${i}.bin`));
    tr.FS.rmdir(inDir);
    tr.FS.rmdir(outDir);
    await Promise.all(jobs);
  }
  shaders.sort((a, b) => (a.name < b.name ? -1 : 1));
  log?.(`${shaders.length} shaders made${failed ? `, ${failed} failed` : ''}`);
  return { shaders, failed };
}

// packer: lib/zstd.js zstdPacker, or null (raw frames: lib/package.js)
export function packageShaders(shaders, packer = null) {
  const dec = new TextDecoder();
  return writeInstalledPackage(shaders.map((s) => ({ name: s.name, glsl: dec.decode(s.glsl), numbers: s.numbers })),
                               packer);
}

// The compile jobs: every variant of the release's lists whose shader there is, and each shader as it is.
// glslOf: Map(stem -> UTF-8 GLSL) (the shaders made, and the NRO's own: release/runtime_glsl.json).
// Returns [{ key (BigInt), stage, text }] in a stable order, each key once.
// ssasr-nx-installer (2026-11-28, renut-nx-webinstaller's form, for the console's 58,040 variants): each shader's
// source decoded and its defaults read once, and a job's text made when it is compiled (a getter), not held for every
// job: the texts of all the variants at once ran Node out of memory (3.3 GB of the heap 27 s into the compile).
export function variantJobs(variants, glslOf) {
  const dec = new TextDecoder(), enc = new TextEncoder();
  const sources = new Map();  // stem -> { source, defaults }
  const sourceOf = (stem) => {
    let s = sources.get(stem);
    if (!s) {
      const glsl = glslOf.get(stem);
      if (!glsl) return null;
      const source = dec.decode(glsl);
      s = { source, defaults: specDefaults(source) };
      sources.set(stem, s);
    }
    return s;
  };
  const jobs = [];
  const keys = new Set();
  let skipped = 0;
  const add = (stem, stage, pairs) => {
    const s = sourceOf(stem);
    if (!s) { skipped++; return; }
    const kept = declaredPairsOf(s.defaults, pairs);  // renut-nx (2026-11-01): as the console does
    const key = fnv1a64(enc.encode(variantText(s.source, kept)));
    if (keys.has(key)) return;
    keys.add(key);
    jobs.push({ key, stage, get text() { return variantText(s.source, kept); } });
  };
  for (const v of variants) add(v.stem, v.stage, v.pairs);
  for (const stem of [...glslOf.keys()].sort()) add(stem, stem.startsWith('ps_') ? 4 : 0, []);
  return { jobs, skipped };
}

// Compiles the jobs with compile(stage, text) -> Promise<{ dksh } | { error }> (one uam, or a pool of workers), at
// most `parallel` at a time. Returns the cache file and the failures.
// ssasr-nx-installer (2026-12-02): dict, the variants' zstd dictionary the workers compress against (compile.setPack),
// makes a version 2 cache.
export async function compileVariants(jobs, compile, parallel, progress, dict = null) {
  const cache = new Map();
  const failures = [];
  let next = 0, done = 0;
  const run = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      const r = await compile(job.stage, job.text);
      if (r.error) failures.push({ key: job.key, error: r.error });
      else cache.set(job.key, r.dksh);
      progress?.(++done / jobs.length);
    }
  };
  await Promise.all(Array.from({ length: parallel }, run));
  return { cache: writeCache(cache, dict), compiled: cache.size, failures };
}

// bao-nx-installer (2026-12-22): makeGlsl, packageShaders and compileVariants in one, a shader at a time, for a game of
// 50,000 shaders (their GLSL is 1.4 GB: never held). Each container is translated, made into GLSL, its variants compiled
// and both compressed, then written to the journal (lib/journal.js), so a run that was stopped goes on where it was.
//   containers: [{ sha, bytes }]; variants: parseVariants' list; own: Map(stem -> GLSL), the NRO's own shaders;
//   glsl(name, hlsl), compile(stage, text) as above, or compile null (the console compiles them); packer: lib/zstd.js;
//   made: the journal's records; add(record): the journal; glslThreads, cores: the pools' sizes.
// Every shader is compiled as it is (the console's fallback while a variant compiles), and each variant that the lists
// name (release/variants.txt, recorded play's; release/variants_more.txt, stand-ins and predicted ones).
// A shader that fails is tried once more, then left out (the game does not draw with it); a variant that fails is left
// to the console. More than MAX_LEFT_OUT shaders, or no worker left, is an error: failed > 0.
// Returns { shaders: writeInstalledPackage's entries, cache: Map(key -> DKSH), failed, errors, leftOut, skipped }.
const TRANSLATE = 100, MAX_LEFT_OUT = 20;

export async function makeShaders({ containers, tr, shaderCommon, glsl, compile, packer, variants, own = new Map(),
                                    made = [], add = () => {}, glslThreads, progress, onShader }) {
  const dec = new TextDecoder(), enc = new TextEncoder();
  const wanted = new Map();
  for (const v of variants) {
    if (!wanted.has(v.stem)) wanted.set(v.stem, []);
    wanted.get(v.stem).push(v);
  }
  const cache = new Map(), shaders = [], errors = [];
  const keep = (r) => {
    shaders.push({ name: r.name, numbers: r.numbers, frame: r.frame, size: r.size, mask: r.mask });
    for (const [k, b] of r.variants || []) cache.set(k, b);
  };
  made.forEach(keep);
  let failed = 0, done = made.length, skipped = 0;
  const leftOut = [];
  const total = made.length + containers.length + own.size;
  const compiled = async (stem, source) => {  // [[key, dksh]]
    if (!compile) return [];
    const defaults = specDefaults(source);
    const texts = new Map();
    const stage = stem.startsWith('ps_') ? 4 : 0;
    for (const pairs of [[], ...(wanted.get(stem) || []).map((v) => v.pairs)]) {
      const text = variantText(source, declaredPairsOf(defaults, pairs));
      texts.set(fnv1a64(enc.encode(text)), text);
    }
    return (await Promise.all([...texts].map(async ([key, text]) => {
      const r = await compile(stage, text);
      if (r.dead) throw Object.assign(new Error(r.error), { dead: true });
      if (r.error) { skipped++; return null; }
      return [key, r.dksh];
    }))).filter(Boolean);
  };
  const outstanding = new Set();
  const start = (name, job) => {
    const p = job().catch((e) => { if (e.dead) throw e; return job(); }).catch((e) => {
      errors.push(`${name}: ${e.message || e}`);
      leftOut.push(name);
      if (e.dead || leftOut.length > MAX_LEFT_OUT) failed = leftOut.length;
    })
      .finally(() => { outstanding.delete(p); progress?.(++done / total); });
    outstanding.add(p);
  };
  tr.FS.writeFile('/shader_common.h', shaderCommon);
  for (let b = 0; b * TRANSLATE < containers.length && !failed; ++b) {
    const batch = containers.slice(b * TRANSLATE, (b + 1) * TRANSLATE);
    const inDir = `/in${b}`, outDir = `/out${b}`;
    tr.FS.mkdir(inDir);
    batch.forEach((c, i) => tr.FS.writeFile(`${inDir}/${i}.bin`, c.bytes));
    tr.callMain([inDir, outDir, '/shader_common.h']);
    const names = tr.FS.readdir(outDir).filter((f) => f.endsWith('.hlsl')).map((f) => f.slice(0, -5)).sort();
    if (names.length !== batch.length) {
      failed += batch.length - names.length;
      errors.push(`the translator made ${names.length} of ${batch.length} shaders`);
    }
    for (const name of names) {
      const hlsl = tr.FS.readFile(`${outDir}/${name}.hlsl`, { encoding: 'utf8' });
      const { source: index, ...numbers } = parseNumbers(tr.FS.readFile(`${outDir}/${name}.txt`, { encoding: 'utf8' }));
      tr.FS.unlink(`${outDir}/${name}.hlsl`);
      tr.FS.unlink(`${outDir}/${name}.txt`);
      const { sha } = batch[Number(index)];
      start(name, async () => {
        const bytes = await glsl(name, hlsl);
        onShader?.(name, bytes);
        const source = dec.decode(bytes);
        const record = { sha, name, numbers, size: bytes.length, mask: boolMask(source), frame: packer.compress(bytes),
                         variants: compile ? await compiled(name, source) : null };
        add(record);
        keep(record);
      });
    }
    batch.forEach((_, i) => tr.FS.unlink(`${inDir}/${i}.bin`));
    tr.FS.rmdir(inDir);
    tr.FS.rmdir(outDir);
    while (outstanding.size > Math.max(32, glslThreads * 4)) await Promise.race(outstanding);
  }
  for (const [stem, text] of own) {
    start(stem, async () => { for (const [k, v] of await compiled(stem, dec.decode(text))) cache.set(k, v); });
  }
  await Promise.all(outstanding);
  return { shaders, cache, failed, errors, leftOut, skipped };
}

// The zstd dictionaries the shaders and their variants are compressed against, made from the player's own: 16 KB pieces
// of about a hundred shaders spread over the game's, 1 MB each (a dictionary trained on this game's shaders, as other
// ports' releases carry, holds pieces of them, so none is in release/; these also pack better: 11.0 against 9.9 times
// for the GLSL, 7.5 against 3.9 for the compiled variants). The program reads either kind.
// Returns { glsl, dksh } (dksh null without compile).
export async function makeDictionaries({ containers, tr, shaderCommon, glsl, compile, size = 1 << 20, piece = 16384 }) {
  const spread = [...containers].sort((a, b) => (a.sha < b.sha ? -1 : 1));
  const count = Math.min(spread.length, Math.ceil(size / piece) * 2);
  const some = Array.from({ length: count }, (_, i) => spread[Math.floor(i * spread.length / count)]);
  tr.FS.writeFile('/shader_common.h', shaderCommon);
  tr.FS.mkdir('/dict_in');
  some.forEach((c, i) => tr.FS.writeFile(`/dict_in/${i}.bin`, c.bytes));
  tr.callMain(['/dict_in', '/dict_out', '/shader_common.h']);
  const names = tr.FS.readdir('/dict_out').filter((f) => f.endsWith('.hlsl')).map((f) => f.slice(0, -5)).sort();
  if (names.length !== count) throw new Error(`the translator made ${names.length} of ${count} shaders`);
  const hlsl = names.map((n) => tr.FS.readFile(`/dict_out/${n}.hlsl`, { encoding: 'utf8' }));
  for (const f of tr.FS.readdir('/dict_out')) if (f !== '.' && f !== '..') tr.FS.unlink(`/dict_out/${f}`);
  some.forEach((_, i) => tr.FS.unlink(`/dict_in/${i}.bin`));
  tr.FS.rmdir('/dict_in');
  tr.FS.rmdir('/dict_out');
  const texts = await Promise.all(names.map((n, i) => glsl(n, hlsl[i])));
  const dec = new TextDecoder();
  const join = (list) => {
    const out = new Uint8Array(Math.min(size, list.reduce((n, b) => n + Math.min(b.length, piece), 0)));
    let at = 0;
    for (const b of list) {
      const n = Math.min(piece, b.length, out.length - at);
      const from = (b.length - n) >> 1;  // the middle: the head of every shader is much the same
      out.set(b.subarray(from, from + n), at);
      at += n;
    }
    return out;
  };
  let dksh = null;
  if (compile) {
    dksh = join(await Promise.all(texts.map(async (t, i) => {
      const r = await compile(names[i].startsWith('ps_') ? 4 : 0, dec.decode(t));
      if (r.error) throw new Error(`${names[i]} did not compile: ${r.error.slice(0, 200)}`);
      return r.dksh;
    })));
  }
  return { glsl: join(texts), dksh };
}
