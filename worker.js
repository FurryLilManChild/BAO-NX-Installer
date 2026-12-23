// renut_nx_ultimate_installer: makes the package off the page's thread (lib/install.js) and streams the zip to the
// download service worker (sw.js). From rr6-nx-installer's and kameo-nx-installer's worker.js (bejeweled3-nx-installer's,
// nfsmw-nx-installer's download stream, GPL-3.0).
import createRenutHlslModule from './wasm/renut_hlsl.mjs';
import createUe3LzxModule from './wasm/ue3lzx.mjs';
import { buildPackage } from './lib/install.js';
import { browserJournal } from './lib/journal.js';
import { CODECS } from './lib/lz4b.js';
import { glslMaker, uamCompile, workerPool } from './lib/pool.js';

const quiet = () => ({ print: () => {}, printErr: () => {} });

async function fetchBytes(url) {
  // no-cache (blur-nx-installer, 2026-11-19): the browser asks the server whether its copy is still current (an
  // unchanged NRO still comes from its cache), so an old copy (GitHub Pages allows 10 minutes) never meets a newer
  // manifest
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function sha256(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

// A release file, checked against the SHA-256 the manifest gives for it.
async function fetchRelease(name, hash) {
  const bytes = await fetchBytes(`./release/${name}`);
  const got = await sha256(bytes);
  if (hash && got !== hash) throw new Error(`release/${name} is not the one the manifest names (${got})`);
  return bytes;
}

// Sends every write as one chunk, and only when the download has asked for more ("pull").
function portSink(port) {
  let credits = 0, cancelled = false, waiting = null;
  port.onmessage = ({ data }) => {
    if (data.type === 'pull') credits++;
    else if (data.type === 'cancel') cancelled = true;
    if (waiting) { const wake = waiting; waiting = null; wake(); }
  };
  return {
    async write(bytes) {
      while (!credits) {
        if (cancelled) throw new Error('the download was cancelled');
        await new Promise((resolve) => (waiting = resolve));
      }
      if (cancelled) throw new Error('the download was cancelled');
      credits--;
      const copy = bytes.slice();
      port.postMessage({ type: 'chunk', buffer: copy.buffer }, [copy.buffer]);
    },
    async close() { port.postMessage({ type: 'end' }); },
    fail(message) { port.postMessage({ type: 'error', message }); },
  };
}

// The game's files: { path (in the game folder), size, read(offset, length) } from the page's Files, or for
// test/browser.html from the test server (HTTP range requests). A file inside a disc image has the image as its file
// and its offset there (lib/xiso.js).
function gameFiles(entries) {
  return entries.map((e) => ({
    path: e.path,
    size: e.size,
    read: e.file
      ? async (offset, length) => {
          const at = (e.offset || 0) + offset;
          return new Uint8Array(await e.file.slice(at, at + length).arrayBuffer());
        }
      : async (offset, length) => {
          // mua2-nx-installer (2026-12-08): the test server's reads retried. On a PC short of memory Chromium refused
          // some range reads ("Failed to fetch", none reaching the server) while 15 workers read large movies; the
          // page itself reads the player's Files (above) and never takes this path.
          for (let tries = 0; ; ++tries) {
            try {
              const r = await fetch(e.url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
              if (!r.ok) throw new Error(`${e.url}: HTTP ${r.status}`);
              return new Uint8Array(await r.arrayBuffer());
            } catch (err) {
              if (tries >= 6) throw err;
              await new Promise((resolve) => setTimeout(resolve, 250 << tries));
            }
          }
        },
  }));
}

// One Web Worker of a script, started and ready, as lib/pool.js takes it.
const startWorker = (script) => new Promise((resolve, reject) => {
  const w = new Worker(script, { type: 'module' });
  let died = () => {};
  w.onerror = (e) => {
    w.terminate();
    died(`${script} stopped: ${e.message || 'no reason given'}`);  // after its start: lib/pool.js
    reject(new Error(`${script}: ${e.message || 'the browser could not load it (use Chrome or Edge; if this is one of them, close other programs to free memory and start again)'}`));
  };
  w.addEventListener('message', ({ data }) => {
    if (data.ready) resolve({ w, version: data.version, zxcVersion: data.zxcVersion, post: (m, t) => w.postMessage(m, t),
                              onDeath: (cb) => { died = cb; },
                              onMessage: (cb) => w.addEventListener('message', ({ data: d }) => cb(d)) });
  }, { once: true });
});

// count of them. bao-nx-installer (2026-12-22): a start that fails is tried again, and a pool goes on with the workers it
// got; only none at all is an error (the Claude app's browser pane refuses every worker a worker starts:
// INSTALLER_BASE.md, testing).
async function startWorkers(script, count) {
  const got = await Promise.all(Array.from({ length: count }, async () => {
    for (let tries = 0; ; ++tries) {
      try {
        return await startWorker(script);
      } catch (error) {
        if (tries >= 4) return error;
        await new Promise((resolve) => setTimeout(resolve, 500 << tries));
      }
    }
  }));
  const workers = got.filter((x) => !(x instanceof Error));
  if (!workers.length) throw got[0];
  return workers;
}

// One kind of worker as lib/install.js takes it: { run, version, stop() }.
async function tool(script, count, wrap) {
  const workers = await startWorkers(script, count);
  return { run: wrap(workerPool(workers)), version: workers[0].version, zxcVersion: workers[0].zxcVersion,
           stop: () => workers.forEach((x) => x.w.terminate()) };
}

self.onmessage = async ({ data }) => {
  const sink = portSink(data.port);
  try {
    const [game, manifest] = (await Promise.all([fetchBytes('./game.json'), fetchBytes('./release/manifest.json')]))
      .map((b) => JSON.parse(new TextDecoder().decode(b)));
    const cores = Math.max(1, Math.min(16, (navigator.hardwareConcurrency || 4) - 1));
    // A GLSL worker (Pyodide, numpy, DXC) holds about 0.5 GB: at most 8, 12 on a device with 16 GB or more, 1 per GB
    // with less than 8 (navigator.deviceMemory, in GB, Chromium only; older versions never say more than 8).
    const memory = navigator.deviceMemory || 8;
    const glslThreads = Math.max(1, Math.min(cores, memory >= 16 ? 12 : Math.min(8, memory)));
    let journal = null;
    const tools = {
      cores,
      glslThreads,
      translator: game.shaders ? await createRenutHlslModule(quiet()) : null,
      ue3lzx: game.shaders ? await createUe3LzxModule(quiet()) : null,
      uamThreads: Math.max(1, Math.ceil(cores / 4)),  // the variants are about a sixth of the work
      openJournal: async (id) => (journal = await browserJournal(id)),
      startGlsl: (n) => tool('./glsl_worker.js', n, glslMaker),
      startUam: (n) => tool('./uam_worker.js', n, uamCompile),
      // 2026-11-23: LZ4 and ZXC (pack_worker.js, lib/lz4b.js CODECS), and the re-encodes' decoders (lib/media.js)
      startPack: (n) => tool('./pack_worker.js', n, (pool) => (bytes, codec) =>
        pool.run({ bytes, codec, level: CODECS[codec].level, block: CODECS[codec].block }, [bytes.buffer]).then((r) => r.bytes)),
      loadWmv3: async () => (await import('./wasm/wmv3.mjs')).default(quiet()),
      loadXma: async () => (await import('./wasm/xma.mjs')).default(quiet()),
      // ssasr-nx-installer (2026-11-28): zstd for the shaders' package (lib/zstd.js, wasm/src/zstd)
      loadZstd: async () => (await import('./wasm/zstd.mjs')).default(quiet()),
    };
    const report = await buildPackage({
      game, manifest, files: gameFiles(data.entries), dlc: gameFiles(data.dlc || []), update: gameFiles(data.update || []),
      fetchRelease, tools, sink,
      compile: data.compile !== false,
      options: data.options || {},
      events: {
        log: (text) => postMessage({ type: 'log', text }),
        progress: (fraction) => postMessage({ type: 'progress', fraction }),
        start: (estimate) => postMessage({ type: 'start', estimate }),
      },
    });
    await journal?.remove?.();  // the package is whole: the kept shaders are not needed again
    postMessage({ type: 'done', seconds: report.seconds, size: report.size });
  } catch (error) {
    const message = error.message || String(error);
    sink.fail(message);
    postMessage({ type: 'error', message });
  }
};
