// End-to-end capture test with a local fake page + fake proxy. Run: node test/capture.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startMockProxy, startMockSite, VALID_AUTH, VALID_TOKEN, VALID_ACCOUNT } from './mock-servers.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const ROOT = path.resolve(HERE, '..');
const RUNNER = path.join(ROOT, 'lib', 'capture-runner.mjs');

async function runCase(mode, expectOk) {
  const proxy = await startMockProxy();
  const site = await startMockSite({ mode });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mcloud-capture-test-'));
  const runtimeDir = path.join(work, 'runtime');
  fs.mkdirSync(runtimeDir);
  fs.writeFileSync(path.join(runtimeDir, 'config.json'), JSON.stringify({ authorization: 'Basic ' + Buffer.from('mobile:' + VALID_ACCOUNT + ':old-expired-token-value').toString('base64') }));
  const out = path.join(work, 'result.json');
  const args = {
    runtimeDir, base: 'http://127.0.0.1:' + proxy.port, captureUrl: site.base + '/w/#/', debugPort: 0,
    dataDir: path.join(work, 'data'), timeoutSec: 25, out, marker: path.join(work, 'pid.json'),
    allowLocalTest: true, headless: true, browserMode: 'isolated',
  };
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', MCLOUD_CAPTURE_HEADLESS: '1', MCLOUD_CAPTURE_ARGS: JSON.stringify(args) };
  const child = spawn(process.execPath, [RUNNER], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let errText = '';
  child.stderr.on('data', (d) => { errText += String(d); });
  const code = await new Promise((resolve) => child.once('exit', resolve));
  let result = null;
  try { result = JSON.parse(fs.readFileSync(out, 'utf8')); } catch {}
  console.log('[' + mode + '] exit=' + code + ' result=' + (result ? JSON.stringify({ ok: result.ok, accountMasked: result.accountMasked, expiresAt: result.expiresAt, source: result.source, modelCount: result.modelCount, error: result.error }) : 'null'));
  if (!result) console.log(errText.slice(-800));
  await proxy.close();
  await site.close();
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {}
  return result;
}

const header = await runCase('header', true);
assert.equal(header.ok, true, 'header capture should succeed');
assert.equal(header.accountMasked, '138****8000');
assert.equal(header.source, 'authorization:fetch');
assert.equal(header.modelCount, 27);

const token = await runCase('token', true);
assert.equal(token.ok, true, 'token capture should succeed');
assert.equal(token.source, 'token:json');
assert.equal(token.accountMasked, '138****8000');
assert.ok(!JSON.stringify(token).includes(VALID_TOKEN), 'result must never contain token');
assert.ok(!JSON.stringify(token).includes(VALID_AUTH), 'result must never contain authorization');
console.log('capture.test OK');
