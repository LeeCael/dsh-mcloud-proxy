// Offline tests for the long-conversation history archive default:
// plugin injects SESSION_ARCHIVE=1 into the proxy child env unless the user
// turned the Settings toggle off, and an explicit SESSION_ARCHIVE in the
// parent environment is never overridden either way.
import assert from 'node:assert/strict';
import { proxyEnv, sessionArchiveView, archiveEnvExplicit, archiveEnvOn } from '../lib/proxy.js';

// 1) Default: no env var, no setting -> archive injected on.
{
  const env = proxyEnv({}, { PATH: '/usr/bin' });
  assert.equal(env.SESSION_ARCHIVE, '1', 'default injects SESSION_ARCHIVE=1');
  assert.equal(env.PATH, '/usr/bin', 'rest of env preserved');
  assert.equal(proxyEnv({ sessionArchive: true }, {}).SESSION_ARCHIVE, '1');
}

// 2) Settings toggle off -> nothing injected (runtime default off applies).
{
  const env = proxyEnv({ sessionArchive: false }, { PATH: '/usr/bin' });
  assert.ok(!('SESSION_ARCHIVE' in env), 'toggle off injects nothing');
  const env2 = proxyEnv({ sessionArchive: false }, { SESSION_ARCHIVE: '  ' });
  assert.ok(!('SESSION_ARCHIVE' in env2), 'blank env var counts as unset and is dropped when off');
}

// 3) Explicit env var wins over the toggle, both directions.
{
  assert.equal(proxyEnv({}, { SESSION_ARCHIVE: '0' }).SESSION_ARCHIVE, '0', 'explicit 0 not overridden by default-on');
  assert.equal(proxyEnv({ sessionArchive: true }, { SESSION_ARCHIVE: '0' }).SESSION_ARCHIVE, '0');
  assert.equal(proxyEnv({ sessionArchive: false }, { SESSION_ARCHIVE: '1' }).SESSION_ARCHIVE, '1', 'explicit 1 not overridden by toggle-off');
  assert.equal(proxyEnv({ sessionArchive: false }, { SESSION_ARCHIVE: 'yes' }).SESSION_ARCHIVE, 'yes');
}

// 4) View reporting for the settings page / status text.
{
  assert.deepEqual(sessionArchiveView({}, {}), { enabled: true, envOverride: null, effectiveOnLaunch: true });
  assert.deepEqual(sessionArchiveView({ sessionArchive: false }, {}), { enabled: false, envOverride: null, effectiveOnLaunch: false });
  assert.deepEqual(sessionArchiveView({}, { SESSION_ARCHIVE: '0' }), { enabled: true, envOverride: false, effectiveOnLaunch: false });
  assert.deepEqual(sessionArchiveView({ sessionArchive: false }, { SESSION_ARCHIVE: 'on' }), { enabled: false, envOverride: true, effectiveOnLaunch: true });
}

// 5) Helpers agree with the runtime's own parsing (['1','true','on','yes']).
{
  for (const v of ['1', 'true', 'on', 'yes', 'ON', ' True ']) assert.equal(archiveEnvOn(v), true, v);
  for (const v of ['0', 'false', 'off', 'no', '', undefined, null]) assert.equal(archiveEnvOn(v), false, String(v));
  assert.equal(archiveEnvExplicit({ SESSION_ARCHIVE: '0' }), true);
  assert.equal(archiveEnvExplicit({ SESSION_ARCHIVE: '' }), false);
  assert.equal(archiveEnvExplicit({}), false);
}

console.log('archive.test OK');
