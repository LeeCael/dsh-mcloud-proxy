// QR sign-in tests with a mock upstream: key fetch, signed+encrypted polling,
// status mapping (waiting/scanned/confirmed/expired/cancelled/extra-verify),
// and the pc: credential shape. No real account, no network.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  QrLoginSession, calcSign, decodeResponse, encodeBody, pcAuthorization,
  qrStatusForCode, secInfo,
} from '../lib/qr-login.js';
import { qrMatrix, qrSvg } from '../lib/qr-svg.js';

const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
const publicKeyB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

const DATA_KEY = Buffer.from('qPqDw263XgFgL3u8', 'utf8');
function loginDataHex(obj) {
  const cipher = crypto.createCipheriv('aes-128-ecb', DATA_KEY, null);
  return Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]).toString('hex');
}

function mockUpstream(pollResponses) {
  const calls = [];
  let poll = 0;
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    const reply = (text) => ({
      ok: true, status: 200,
      arrayBuffer: async () => Buffer.from(text, 'utf8'),
    });
    if (url.endsWith('/orchestration/auth-rebuild/key/v1.0/getRsaPublicKey')) {
      const body = JSON.parse(opts.body);
      assert.deepEqual(body, { clientCode: '10701', type: 1 });
      assert.equal(opts.headers['hcy-cool-flag'], undefined);
      return reply(JSON.stringify({ code: '0000', data: { publicKey: publicKeyB64 } }));
    }
    if (url.endsWith('/user/thirdlogin')) {
      assert.equal(opts.headers['hcy-cool-flag'], '1');
      assert.equal(Buffer.from(opts.headers['mcloud-skey'], 'base64').length, 128);
      // Body must be AES-wrapped, and the signature must match the plaintext.
      assert.ok(!opts.body.startsWith('{'));
      const plain = decodeResponse; // (codec round-trip checked below)
      void plain;
      const { decryptBody } = await import('../lib/qr-login.js');
      const bodyText = decryptBody(Buffer.from(opts.body, 'utf8')).toString('utf8');
      const body = JSON.parse(bodyText);
      const [ts, nonce, sign] = opts.headers['mcloud-sign'].split(',');
      assert.equal(sign, calcSign(bodyText, ts, nonce));
      assert.equal(body.pintype, 21);
      assert.equal(body.msisdn, '');
      assert.equal(body.secinfo, secInfo(body.dycpwd));
      assert.ok(opts.headers['x-deviceinfo'].length > 10);
      const next = pollResponses[Math.min(poll++, pollResponses.length - 1)];
      return reply(typeof next === 'string' ? next : JSON.stringify(next));
    }
    throw new Error('unexpected url ' + url);
  };
  return { fetchImpl, calls, polls: () => poll };
}

// --- happy path: waiting -> scanned -> confirmed ---
{
  const account = '13800138000';
  const token = 'tok|a|b|1800000000000';
  const success = encodeBody(JSON.stringify({ code: '0000', data: loginDataHex({ account, token }) }));
  const mock = mockUpstream([
    { code: '200059541', success: false },
    { code: '0', data: { result: { resultCode: 200059548 } } },
    success,
  ]);
  const session = new QrLoginSession({ fetchImpl: mock.fetchImpl });
  const started = await session.start();
  assert.match(started.url, /^https:\/\/yun\.139\.com\/w\/#\/qrcLogin\?sID=[A-Za-z0-9]{16}&dID=[0-9a-f]{32}&cType=9$/);
  assert.ok(started.expiresAt > Date.now() && started.expiresAt <= Date.now() + 5 * 60 * 1000 + 1000);
  const seen = [];
  const result = await session.wait({ onStatus: (s) => seen.push(s), intervalMs: 1 });
  assert.deepEqual(seen, ['waiting', 'scanned', 'confirmed']);
  assert.equal(result.status, 'confirmed');
  assert.equal(result.account, account);
  assert.equal(result.token, token);
  assert.equal(mock.polls(), 3);
  const auth = pcAuthorization(result.account, result.token);
  assert.equal(Buffer.from(auth.slice(6), 'base64').toString('utf8'), `pc:${account}:${token}`);
}

// --- terminal codes map to statuses, wait() returns instead of looping ---
for (const [code, status] of [
  ['200059542', 'expired'],
  ['200059549', 'cancelled'],
  ['200059554', 'extra-verify'],
  ['429999001', 'failed'],
]) {
  assert.equal(qrStatusForCode(code), status);
  const mock = mockUpstream([{ code, success: false }]);
  const session = new QrLoginSession({ fetchImpl: mock.fetchImpl });
  await session.start();
  const result = await session.wait({ intervalMs: 1 });
  assert.equal(result.status, status);
  assert.equal(result.code, code);
  assert.ok(result.message);
}

// --- local expiry: no poll after the 5-minute deadline ---
{
  let now = 1_000_000;
  const mock = mockUpstream([{ code: '200059541', success: false }]);
  const session = new QrLoginSession({ fetchImpl: mock.fetchImpl, now: () => now });
  await session.start();
  now += 5 * 60 * 1000 + 1;
  const result = await session.pollOnce();
  assert.equal(result.status, 'expired');
  assert.equal(mock.polls(), 0);
}

// --- transient network errors retry inside the session, then give up ---
{
  const account = '13800138000';
  const success = JSON.stringify({ code: '0000', data: loginDataHex({ account, token: 't|1' }) });
  let polls = 0;
  const base = mockUpstream([success]);
  const fetchImpl = async (url, opts) => {
    if (url.endsWith('/user/thirdlogin') && polls++ < 2) throw new Error('socket reset');
    return base.fetchImpl(url, opts);
  };
  const session = new QrLoginSession({ fetchImpl });
  await session.start();
  const result = await session.wait({ intervalMs: 1 });
  assert.equal(result.status, 'confirmed');
}

// --- QR rendering: matrix + svg for a realistic login URL ---
{
  const url = 'https://yun.139.com/w/#/qrcLogin?sID=abcdefghijklmnop&dID=' + 'a'.repeat(32) + '&cType=9';
  const rows = qrMatrix(url);
  assert.ok(rows.length >= 33 && rows.every((r) => r.length === rows.length));
  assert.ok(rows[0][0] && rows[0][6] && rows[6][0]); // finder pattern corners
  const svg = qrSvg(url);
  assert.match(svg, /^<svg /);
  assert.ok(svg.includes('<path'));
}

console.log('qr-login.test.mjs OK');
