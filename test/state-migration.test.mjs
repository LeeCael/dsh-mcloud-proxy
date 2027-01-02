// Login-state migration: pre-1.5 package-dir state must survive a plugin
// update (package dir replaced) without logging the user out.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configHasCredentials, freePort, launchProxy, migrateRuntimeState, proxyHealth, readRuntimeConfig, sleep } from '../lib/proxy.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcloud-state-test-'));
const stateDir = path.join(root, 'state');
const oldPkg = path.join(root, 'pkg-old', 'runtime');
const newPkg = path.join(root, 'pkg-new', 'runtime');
fs.mkdirSync(oldPkg, { recursive: true });
fs.mkdirSync(newPkg, { recursive: true });

const port = await freePort();
const mockAuth = 'Basic ' + Buffer.from('pc:13800138000:mock-token|1893456000000|sig').toString('base64');
fs.writeFileSync(path.join(oldPkg, 'config.json'), JSON.stringify({
  host: '127.0.0.1', port, apiKey: 'sk-mock', authorization: mockAuth,
  account: '13800138000', realToken: 'mock-token', userId: 'u1',
}));
fs.writeFileSync(path.join(oldPkg, 'sessions.json'), '{"conv1":"sess1"}');
fs.writeFileSync(path.join(oldPkg, 'identity.txt'), 'mock identity');
// Fresh package as shipped by an update: empty credentials.
fs.writeFileSync(path.join(newPkg, 'config.json'), JSON.stringify({ host: '127.0.0.1', port, authorization: '', account: '', realToken: '' }));

// 1) First 1.5.0 start: package state migrates into the state dir.
let migrated = migrateRuntimeState(oldPkg, stateDir);
assert.deepEqual(migrated.sort(), ['config.json', 'identity.txt', 'sessions.json']);
assert.equal(readRuntimeConfig(stateDir).authorization, mockAuth);
assert.equal(fs.readFileSync(path.join(stateDir, 'sessions.json'), 'utf8'), '{"conv1":"sess1"}');
// Source copy is left in place (rollback), not deleted.
assert.equal(readRuntimeConfig(oldPkg).authorization, mockAuth);

// 2) Simulated update: package dir replaced by the fresh one, state dir kept.
//    Migration must NOT overwrite live credentials with the empty shipped config.
migrated = migrateRuntimeState(newPkg, stateDir);
assert.deepEqual(migrated, []);
assert.equal(readRuntimeConfig(stateDir).authorization, mockAuth, 'update must not log the user out');

// 3) State config without credentials + package copy with credentials (e.g.
//    apiKey was generated into state first) still recovers the login.
const state2 = path.join(root, 'state2');
fs.mkdirSync(state2, { recursive: true });
fs.writeFileSync(path.join(state2, 'config.json'), JSON.stringify({ apiKey: 'sk-only' }));
migrateRuntimeState(oldPkg, state2);
assert.equal(readRuntimeConfig(state2).authorization, mockAuth);
assert.ok(configHasCredentials(readRuntimeConfig(state2)));

// 4) Real runtime launched from the NEW package dir reads state-dir login:
//    health reports authorization configured and configPath inside state dir,
//    and the model list is served (sync path works offline for the catalog).
const here = path.dirname(fileURLToPath(import.meta.url));
fs.copyFileSync(path.join(here, '..', 'runtime', 'server.mjs'), path.join(newPkg, 'server.mjs'));
fs.writeFileSync(path.join(newPkg, 'package.json'), JSON.stringify({ version: '1.5.0' }));
const launched = launchProxy(newPkg, { stateDir });
try {
  let health = null;
  for (let i = 0; i < 40 && !health; i++) { await sleep(250); health = await proxyHealth('http://127.0.0.1:' + port); }
  assert.ok(health, 'proxy from new package dir starts');
  assert.equal(health.authorizationConfigured, true, 'login survives package replacement');
  assert.equal(health.configPath, path.join(stateDir, 'config.json'));
  const models = await fetch('http://127.0.0.1:' + port + '/v1/models', { headers: { authorization: 'Bearer sk-mock' } }).then((r) => r.json());
  assert.ok(Array.isArray(models.data) && models.data.length > 0, 'model catalog served after update');
  // Logs land in the state dir, not the package dir.
  assert.ok(fs.existsSync(path.join(stateDir, 'server.log')), 'server.log in state dir');
  assert.ok(!fs.existsSync(path.join(newPkg, 'server.log')), 'no server.log in package dir');
} finally {
  try { process.kill(launched.pid, 'SIGTERM'); } catch {}
}
console.log('state-migration tests passed');
