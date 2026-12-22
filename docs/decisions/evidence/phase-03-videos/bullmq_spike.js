const bullmq = require('bullmq');
const { Queue, Worker, UnrecoverableError } = bullmq;
const BACKEND = process.env.BACKEND || 'redis';
const PG_URL = process.env.PG_URL || 'postgres://postgres:spike@spike-pg:5432/postgres';
const IORedis = BACKEND === 'redis' ? require('ioredis') : null;
const Q = (name, o) => BACKEND === 'pg' ? new Queue(name, { ...o, connection: PG_URL }, bullmq.createPostgresBackend) : new Queue(name, { ...o, connection: new IORedis({ host: 'spike-redis', port: 6379, maxRetriesPerRequest: null }) });
const W = (name, fn, o = {}) => BACKEND === 'pg' ? new Worker(name, fn, { ...o, connection: PG_URL }, bullmq.createPostgresBackend) : new Worker(name, fn, { ...o, connection: new IORedis({ host: 'spike-redis', port: 6379, maxRetriesPerRequest: null }) });
const out = [];
const log = (k, v) => { out.push([k, v]); console.log(k.padEnd(62), JSON.stringify(v)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  if (BACKEND === 'pg') { const { Pool } = require('pg'); const pool = new Pool({ connectionString: PG_URL }); const c = await pool.connect(); await bullmq.runMigrations(c); c.release(); await pool.end(); }
  console.log('BACKEND =', BACKEND);
  const mk = async (name, defaultJobOptions) => {
    const q = Q(name, { defaultJobOptions });
    await q.obliterate({ force: true }).catch(() => {});
    return q;
  };
  // A) completed job retained (default), re-add same jobId
  {
    const q = await mk('qa');
    const w = W('qa', async () => 'ok', {  });
    const j1 = await q.add('p', { v: 1 }, { jobId: 'vid-1' });
    await sleep(800);
    log('A1 job vid-1 state after processing (default retention)', await j1.getState());
    const j2 = await q.add('p', { v: 2 }, { jobId: 'vid-1' });
    log('A2 re-add same jobId after COMPLETED retained -> new job created?', { sameId: j2.id === 'vid-1', data: (await q.getJob('vid-1')).data, counts: await q.getJobCounts('waiting', 'completed', 'failed') });
    await w.close(); await q.close();
  }
  // B) failed job retained, re-add same jobId
  {
    const q = await mk('qb');
    const w = W('qb', async () => { throw new UnrecoverableError('bad media'); });
    await q.add('p', { v: 1 }, { jobId: 'vid-2', attempts: 3 });
    await sleep(800);
    log('B1 vid-2 state after UnrecoverableError, attempts=3', await (await q.getJob('vid-2')).getState());
    log('B2 attemptsMade for unrecoverable job', (await q.getJob('vid-2')).attemptsMade);
    await q.add('p', { v: 2 }, { jobId: 'vid-2' });
    log('B3 re-add after FAILED retained -> counts', await q.getJobCounts('waiting', 'completed', 'failed'));
    await w.close(); await q.close();
  }
  // C) removeOnComplete true -> re-add works
  {
    const q = await mk('qc', { removeOnComplete: true, removeOnFail: { count: 100 } });
    let runs = 0;
    const w = W('qc', async () => { runs++; return 'ok'; });
    await q.add('p', {}, { jobId: 'vid-3' });
    await sleep(800);
    log('C1 completed job with removeOnComplete=true still exists?', !!(await q.getJob('vid-3')));
    await q.add('p', {}, { jobId: 'vid-3' });
    await sleep(800);
    log('C2 runs after re-add with same jobId (expect 2)', runs);
    await w.close(); await q.close();
  }
  // D) duplicate add while waiting/active
  {
    const q = await mk('qd');
    const a = await q.add('p', { n: 1 }, { jobId: 'vid-4' });
    const b = await q.add('p', { n: 2 }, { jobId: 'vid-4' });
    log('D1 two adds same jobId while waiting -> counts', await q.getJobCounts('waiting', 'active'));
    log('D2 stored payload is the FIRST one', (await q.getJob('vid-4')).data);
    await q.close();
  }
  // E) manual remove then re-add
  {
    const q = await mk('qe');
    const w = W('qe', async () => 'ok', {  });
    await q.add('p', {}, { jobId: 'vid-5' });
    await sleep(800);
    await (await q.getJob('vid-5')).remove();
    await q.add('p', {}, { jobId: 'vid-5' });
    await sleep(800);
    log('E1 remove() then re-add -> completed count (expect 1, processed again)', (await q.getJobCounts('completed')).completed);
    await w.close(); await q.close();
  }
  // F) defaults
  {
    const w = W('qf', async () => 'ok', {  });
    const o = w.opts;
    log('F1 Worker defaults', { lockDuration: o.lockDuration, stalledInterval: o.stalledInterval, maxStalledCount: o.maxStalledCount, concurrency: o.concurrency, lockRenewTime: w.lockRenewTime || o.lockRenewTime });
    await w.close();
  }
  // G) long job (7s) with lockDuration 3s keeps lock via auto renew
  {
    const q = await mk('qg');
    let stalled = 0;
    const w = W('qg', async () => { await sleep(7000); return 'done'; }, { lockDuration: 3000, stalledInterval: 2000 });
    w.on('stalled', () => stalled++);
    await q.add('p', {}, { jobId: 'vid-6' });
    await sleep(9500);
    log('G1 7s job, lockDuration=3s, event-loop free: state / stalled events', { state: await (await q.getJob('vid-6')).getState(), stalled });
    await w.close(); await q.close();
  }
  // H) event-loop blocked (simulates heavy sync work) -> stalled
  {
    const q = await mk('qh');
    let stalled = 0, failed = 0;
    const w = W('qh', async () => { const t = Date.now(); while (Date.now() - t < 6000) {} return 'x'; }, { lockDuration: 2000, stalledInterval: 1000, maxStalledCount: 1 });
    w.on('stalled', () => stalled++); w.on('failed', () => failed++);
    await q.add('p', {}, { jobId: 'vid-7' });
    await sleep(10000);
    log('H1 6s BLOCKING job, lockDuration=2s: state / stalled / failed events', { state: await (await q.getJob('vid-7')).getState(), stalled, failed });
    await w.close(); await q.close();
  }
  process.exit(0);
})().catch((e) => { console.error('ERRO', e); process.exit(1); });
