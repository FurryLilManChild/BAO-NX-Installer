// bao-nx-installer (2026-12-22): the shaders of an Unreal Engine 3 game (Batman: Arkham Origins), which sit inside its
// packages (.xxx), each package a row of LZX blocks (XMemCompress). release/shader_records.json (bao-nx's
// tools/bao_shader_records.py) names the few packages and blocks that together hold every shader, so 337 MB are unpacked
// in place of the whole game:
//   { count, groups: [ { dlc: null (the disc) or a DLC's name, shaders, files: [ { path, size, runs: [ [offset, bits,
//     [stored, size, ...], [at, length, sha, ...]], ... ] } ] } ] }
// A run is blocks side by side, unpacked one by one and joined (bits: the LZX window, 0: stored as it is); a container
// sits at "at" in the joined bytes, with the first 24 hex digits of its SHA-256.
// The DLC is optional: a DLC's shaders are read from its package (lib/stfs.js) when the player gives it.
import { sha256 } from './sources.js';
import { readStfs } from './stfs.js';

// mod: wasm/ue3lzx's module. Returns unpack(stored, size, bits) -> Uint8Array.
export function ue3Unpacker(mod) {
  return (stored, size, bits) => {
    if (!bits) return stored.subarray(0, size);
    const src = mod._malloc(stored.length), dst = mod._malloc(size);
    try {
      mod.HEAPU8.set(stored, src);
      const rc = mod._ue3_unpack(src, stored.length, dst, size, bits);
      if (rc) throw new Error(`a package block did not unpack (LZX error ${rc}): is this copy of the game damaged?`);
      return mod.HEAPU8.slice(dst, dst + size);
    } finally {
      mod._free(src);
      mod._free(dst);
    }
  };
}

const keyOf = (f) => `${f.path.replace(/\\/g, '/').toLowerCase()}:${f.size}`;

// The DLC packages the player gave, as { name, files: Map(path:size -> file) }.
async function openPackages(dlc) {
  const out = [];
  for (const d of dlc) {
    let pkg;
    try {
      pkg = await readStfs(d.read, d.size);
    } catch (e) {
      throw new Error(`${d.path}: ${e.message || e}`);
    }
    out.push({ name: pkg.name, files: new Map(pkg.files.map((f) => [keyOf(f), f])) });
  }
  return out;
}

// files, dlc: [{ path, size, read(offset, length) }]; done: a Set of container hashes already made (lib/journal.js),
// not read again. Returns { containers: [{ sha, bytes }] (each once), wanted (all of them, the done ones too), dlc }.
export async function ue3Containers({ files, dlc = [], records, unpack, log = () => {}, done = new Set() }) {
  const containers = [];
  const seen = new Set();
  const byPath = new Map(files.map((f) => [f.path.replace(/\\/g, '/').toLowerCase(), f]));
  const packages = await openPackages(dlc);
  const names = [];
  for (const group of records.groups) {
    let find;
    if (group.dlc === null) {
      find = (f) => byPath.get(f.path.toLowerCase());
    } else {
      const has = packages.map((p) => ({ p, n: group.files.filter((f) => p.files.has(keyOf(f))).length }))
        .sort((a, b) => b.n - a.n)[0];
      if (!has?.n) continue;  // this DLC was not given
      if (has.n !== group.files.length) {
        throw new Error(`${has.p.name}: ${group.files.length - has.n} of the files its shaders are in are missing ` +
                        '(another version of this DLC, or a damaged one)');
      }
      find = (f) => has.p.files.get(keyOf(f));
      names.push(has.p.name);
    }
    let count = 0;
    for (const f of group.files) {
      const runs = f.runs.filter(([, , , c]) => {
        for (let i = 2; i < c.length; i += 3) if (!done.has(c[i]) && !seen.has(c[i])) return true;
        return false;
      });
      for (const [, , , c] of f.runs) count += c.length / 3;
      for (const [, , , c] of f.runs) for (let i = 2; i < c.length; i += 3) if (done.has(c[i])) seen.add(c[i]);
      if (!runs.length) continue;
      const file = find(f);
      if (!file) throw new Error(`${f.path} is missing: it holds some of the game's shaders`);
      let whole = null;  // a file in a DLC package is read once: its blocks are scattered over the package
      const read = group.dlc === null ? file.read : async (offset, length) => {
        whole ??= await file.read();
        return whole.subarray(offset, offset + length);
      };
      for (const [offset, bits, sizes, c] of runs) {
        let stored = 0, size = 0;
        for (let i = 0; i < sizes.length; i += 2) { stored += sizes[i]; size += sizes[i + 1]; }
        const from = await read(offset, stored);
        const data = new Uint8Array(size);
        for (let i = 0, s = 0, d = 0; i < sizes.length; s += sizes[i], d += sizes[i + 1], i += 2) {
          data.set(unpack(from.subarray(s, s + sizes[i]), sizes[i + 1], bits), d);
        }
        for (let i = 0; i < c.length; i += 3) {
          const sha = c[i + 2];
          if (seen.has(sha)) continue;
          const bytes = data.slice(c[i], c[i] + c[i + 1]);
          if ((await sha256(bytes)).slice(0, 24) !== sha) {
            throw new Error(`${f.path}: a shader in it is not the release's (a changed or damaged file)`);
          }
          seen.add(sha);
          containers.push({ sha, bytes });
        }
      }
    }
    log(`${group.dlc === null ? 'The game' : names[names.length - 1]}: ${count} shaders found.`);
  }
  return { containers, wanted: seen, dlc: names };
}
