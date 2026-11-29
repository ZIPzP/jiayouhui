'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jyh-task-recovery-'));
const creditFile = path.join(tmpRoot, 'credits.json');
const jobsDir = path.join(tmpRoot, 'jobs');
const upstreamCalls = [];
let upstreamDelayMs = 400;
let upstreamMode = 'valid';

function reservePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function planBody(days, expectedDays) {
  return JSON.stringify({
    title: '测试家庭行程',
    summary: '测试行程摘要',
    days: Array.from({ length: expectedDays }, (_, i) => ({
      day: i + 1,
      dateLabel: `12月${i + 1}日 周二`,
      title: `第 ${i + 1} 天`,
      schedule: [{ time: '上午', activity: `景点 ${i + 1}`, detail: '测试安排' }],
      meals: [],
      transport: '地铁',
      accommodation: '酒店',
      costPerPerson: '300 元'
    })),
    transportPlan: { outbound: '高铁', inbound: '高铁', local: '地铁' },
    budget: { transport: '100', accommodation: '100', meals: '100', tickets: '0', totalPerPerson: '300', note: '测试' },
    dietaryNotes: [],
    tips: ['测试提醒']
  });
}

function startUpstream() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      upstreamCalls.push(body);
      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        const content = upstreamMode === 'invalid'
          ? JSON.stringify({ title: '不完整', summary: '', days: [] })
          : planBody(2, 2);
        res.end(JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }]
        }));
      }, upstreamDelayMs);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function startApp(port, upstreamPort) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      HOST: '127.0.0.1',
      AI_API_KEY: 'server-test-key',
      AI_INVITE_CODE: 'task-recovery-invite',
      AI_BASE_URL: `http://127.0.0.1:${upstreamPort}`,
      AI_ALLOW_PRIVATE_BASE_URL: '1',
      AI_CREDIT_FILE: creditFile,
      JOB_STORE_DIR: jobsDir,
      SHUTDOWN_TEST_MODE: '1',
      SHUTDOWN_JOB_GRACE_MS: '2000'
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
  let output = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server start timeout: ${output}`)), 15000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      if (output.includes('已启动')) { clearTimeout(timer); resolve(); }
    });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.once('exit', (code) => {
      if (code !== null) { clearTimeout(timer); reject(new Error(`server exited: ${code}: ${output}`)); }
    });
  });
  return child;
}

function waitExit(child, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null) return resolve(child.exitCode);
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('server did not exit in time'));
    }, timeoutMs);
    child.once('exit', (code) => { clearTimeout(timer); resolve(code); });
  });
}

async function waitJob(base, jobId) {
  for (let i = 0; i < 80; i++) {
    const response = await fetch(base + '/api/job?id=' + jobId);
    if (response.ok) {
      const job = await response.json();
      if (job.status !== 'running') return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('job polling timeout');
}

async function submitPlan(base, clientId = 'client_shutdown_test_1234') {
  const inviteResponse = await fetch(base + '/api/ai/invite', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'task-recovery-invite', clientId })
  });
  assert.equal(inviteResponse.status, 200);
  const { aiToken } = await inviteResponse.json();
  const response = await fetch(base + '/api/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      destinationId: 'beijing',
      origin: '上海',
      startDate: '2026-12-01',
      endDate: '2026-12-02',
      days: 2,
      transport: '飞机',
      adults: 2,
      elderly: 1,
      children: 1,
      aiToken,
      clientId,
      lang: 'zh'
    })
  });
  assert.equal(response.status, 200);
  return { clientId, ...(await response.json()) };
}

function readLedger() {
  return JSON.parse(fs.readFileSync(creditFile, 'utf8'));
}

test.after(() => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
});

test('正常关闭会等待后台任务完成', async (t) => {
  fs.rmSync(jobsDir, { recursive: true, force: true });
  try { fs.unlinkSync(creditFile); } catch {}
  upstreamDelayMs = 400;
  const upstream = await startUpstream();
  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const child = await startApp(port, upstream.port);
  t.after(() => {
    if (!child.killed) child.kill('SIGKILL');
    upstream.server.close();
  });
  const { jobId } = await submitPlan(base);
  await new Promise((resolve) => setTimeout(resolve, 50));
  child.send('shutdown');
  assert.equal(await waitExit(child), 0);
  const file = path.join(jobsDir, jobId + '.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.status, 'done');
  assert.equal(saved.result.provider, 'ai', saved.result.aiError || '');
  assert.equal(readLedger().accounts.c_client_shutdown_test_1234.credits, 12);
});

test('关闭超时会中断任务并退款，重复退款不会重复加额度', async (t) => {
  fs.rmSync(jobsDir, { recursive: true, force: true });
  try { fs.unlinkSync(creditFile); } catch {}
  upstreamDelayMs = 5000;
  const upstream = await startUpstream();
  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const child = await startApp(port, upstream.port);
  t.after(() => {
    if (!child.killed) child.kill('SIGKILL');
    upstream.server.close();
  });
  const { jobId } = await submitPlan(base);
  child.send('shutdown');
  assert.equal(await waitExit(child), 0);
  const file = path.join(jobsDir, jobId + '.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.status, 'error');
  assert.equal(saved.refunded, true);
  assert.equal(readLedger().accounts.c_client_shutdown_test_1234.credits, 15);
});

test('启动时恢复已过期 running 记录并幂等退款', async (t) => {
  fs.rmSync(jobsDir, { recursive: true, force: true });
  fs.mkdirSync(jobsDir, { recursive: true });
  try { fs.unlinkSync(creditFile); } catch {}
  const credits = require('../lib/credits');
  const previous = process.env.AI_CREDIT_FILE;
  process.env.AI_CREDIT_FILE = creditFile;
  const accountId = 'client_recovery_existing_1';
  const chargeId = 'ch_recovery_existing_1';
  const charged = credits.consume(accountId, 'plan', chargeId);
  assert.equal(charged.status.credits, 12);
  const jobId = 'j' + 'a'.repeat(32);
  fs.writeFileSync(path.join(jobsDir, jobId + '.json'), JSON.stringify({
    status: 'running',
    createdAt: Date.now() - 600000,
    expiresAt: Date.now() - 300000,
    owner: '127.0.0.1',
    charge: { accountId, chargeId, action: 'plan', amount: 3 },
    refunded: false
  }));
  const upstream = await startUpstream();
  const port = await reservePort();
  const child = await startApp(port, upstream.port);
  t.after(() => {
    if (!child.killed) child.kill('SIGKILL');
    upstream.server.close();
    if (previous === undefined) delete process.env.AI_CREDIT_FILE;
    else process.env.AI_CREDIT_FILE = previous;
  });
  const job = await waitJob(`http://127.0.0.1:${port}`, jobId);
  assert.equal(job.status, 'error');
  assert.match(job.error, /额度/);
  assert.equal(readLedger().accounts.c_client_recovery_existing_1.credits, 15);
  child.send('shutdown');
  await waitExit(child);
  assert.equal(readLedger().accounts.c_client_recovery_existing_1.credits, 15);

  // 再次启动时任务已经是 error 状态，不能重复退款。
  const child2 = await startApp(port, upstream.port);
  const job2 = await waitJob(`http://127.0.0.1:${port}`, jobId);
  assert.equal(job2.status, 'error');
  assert.equal(readLedger().accounts.c_client_recovery_existing_1.credits, 15);
  child2.send('shutdown');
  await waitExit(child2);
});

test('AI 返回不完整行程时降级且不扣额度', async (t) => {
  fs.rmSync(jobsDir, { recursive: true, force: true });
  try { fs.unlinkSync(creditFile); } catch {}
  upstreamDelayMs = 50;
  upstreamMode = 'invalid';
  const upstream = await startUpstream();
  t.after(() => {
    upstream.server.close();
    upstreamMode = 'valid';
  });
  const port = await reservePort();
  const base = `http://127.0.0.1:${port}`;
  const child = await startApp(port, upstream.port);
  t.after(() => { if (!child.killed) child.kill('SIGKILL'); });
  const clientId = 'client_invalid_plan_123';
  const { jobId } = await submitPlan(base, clientId);
  const job = await waitJob(base, jobId);
  assert.equal(job.status, 'done');
  assert.equal(job.result.provider, 'rule');
  assert.match(job.result.aiError, /结构不完整/);
  assert.equal(readLedger().accounts.c_client_invalid_plan_123.credits, 15);
  child.send('shutdown');
  await waitExit(child);
});
