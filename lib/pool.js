// banjo-nx-installer: jobs on several workers (Pyodide, DXC and uam are single threaded: one instance per worker).
// workers: objects with post(message, transfer) and onMessage(callback), over Web Workers (the page) or
// worker_threads (the Node tests). A worker answers { id, ... } to { id, ... } (glsl_worker.js, uam_worker.js).
// bao-nx-installer (2026-12-22): a worker may also have onDeath(callback): its jobs then go to another one (twice at most;
// one whose data was transferred to it cannot), or are answered { id, error, dead: true }, so nothing waits for ever.
export function workerPool(workers) {
  const pending = new Map();  // id -> { resolve, worker, message, again }
  const load = workers.map(() => 0);
  let nextId = 0;
  const send = (job, transfer) => {
    let best = 0;
    for (let i = 1; i < load.length; ++i) if (load[i] < load[best]) best = i;
    if (load[best] === Infinity) return job.resolve({ error: 'every worker of the browser stopped', dead: true });
    load[best]++;
    job.worker = best;
    const id = nextId++;
    pending.set(id, job);
    workers[best].post({ ...job.message, id }, transfer);
  };
  workers.forEach((w, i) => {
    w.onMessage((reply) => {
      if (reply.id === undefined) return;  // the worker's "ready"
      const job = pending.get(reply.id);
      if (!job) return;
      load[i]--;
      pending.delete(reply.id);
      job.resolve(reply);
    });
    w.onDeath?.((why) => {
      load[i] = Infinity;
      for (const [id, job] of [...pending]) {
        if (job.worker !== i) continue;
        pending.delete(id);
        if (job.again > 0) { job.again--; send(job, []); }
        else job.resolve({ error: why, dead: true });
      }
    });
  });
  return {
    size: workers.length,
    // ssasr-nx-installer (2026-12-02): one message to every worker (a setting each keeps: uam_worker.js's dictionary),
    // resolved when all have answered
    broadcast(message) {
      return Promise.all(workers.map((w, i) => new Promise((resolve) => {
        if (load[i] === Infinity) return resolve({ dead: true });
        load[i]++;
        const id = nextId++;
        pending.set(id, { resolve, worker: i, message, again: 0 });
        w.post({ ...message, id });
      })));
    },
    run(message, transfer = []) {
      return new Promise((resolve) => send({ resolve, message, again: transfer.length ? 0 : 2 }, transfer));
    },
  };
}

// uam_worker.js's jobs: compile(stage, text) -> { dksh } or { error }
export const uamCompile = (pool) => {
  const compile = (stage, text) => pool.run({ stage, text })
    .then((r) => (r.error !== undefined ? { error: r.error, dead: r.dead } : { dksh: r.dksh }));
  // ssasr-nx-installer (2026-12-02; the user: "Add dictionary-compressed shader caches"): every worker given the
  // variants' zstd dictionary (release/deko3d_shaders.dict) and level; from then on each DKSH comes back as one zstd
  // frame against it (or raw where the frame would not be smaller), for a version 2 cache (lib/variants.js writeCache)
  compile.setPack = (dict, level) => pool.broadcast({ pack: { dict, level } }).then((replies) => {
    const bad = replies.find((r) => r.error !== undefined && !r.dead);
    if (bad) throw new Error(`the variants' dictionary was refused: ${bad.error}`);
  });
  return compile;
};

// glsl_worker.js's jobs: glsl(name, hlsl) -> UTF-8 GLSL, or throws
export const glslMaker = (pool) => (name, hlsl) => pool.run({ name, hlsl }).then((r) => {
  if (r.error !== undefined) throw Object.assign(new Error(r.error), { dead: r.dead });
  return r.glsl;
});
