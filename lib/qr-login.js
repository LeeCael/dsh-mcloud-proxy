/**
 * QR-code sign-in for China Mobile Cloud (MCloud), pure HTTP — no browser needed,
 * so it also works where the isolated-Chromium capture cannot run (e.g. Safari).
 *
 * Flow (the official web client's own QR login, protocol parameters cross-checked
 * against the MIT-licensed Cnotech/cloud139 implementation; this code is an
 * independent reimplementation):
 *   1. POST yun.139.com/orchestration/auth-rebuild/key/v1.0/getRsaPublicKey
 *      -> RSA public key; a random 16-char session secret is RSA-PKCS1 wrapped
 *         into the `mcloud-skey` header.
 *   2. The QR content is just a URL the client renders locally:
 *      https://yun.139.com/w/#/qrcLogin?sID=<16 random>&dID=<device id>&cType=9
 *      Valid for 5 minutes.
 *   3. Poll POST user-njs.yun.139.com/user/thirdlogin every 2s (signed with
 *      `mcloud-sign`, body AES-256-CBC wrapped) until the phone confirms;
 *      the success payload carries account + token.
 *   4. The credential is Basic base64("pc:<account>:<token>"), handed to the
 *      local proxy's existing /setup save+verify chain by the caller.
 *
 * Nothing here logs the QR content, session id, account or token.
 */
import crypto from 'node:crypto';

export const QR_WEB_ORIGIN = 'https://yun.139.com';
export const QR_USER_ORIGIN = 'https://user-njs.yun.139.com';
const KEY_PATH = '/orchestration/auth-rebuild/key/v1.0/getRsaPublicKey';
const LOGIN_PATH = '/user/thirdlogin';
export const QR_TTL_MS = 5 * 60 * 1000;
export const QR_POLL_MS = 2000;

// Fixed web-protocol codec parameters (not per-session secrets).
const BODY_KEY = Buffer.from('UqEZkrjCKfa02pP6jntzFmkzOz86zHUC', 'utf8'); // AES-256
const DATA_KEY = Buffer.from('qPqDw263XgFgL3u8', 'utf8'); // AES-128

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function randomAlnum(len) {
  let out = '';
  for (const b of crypto.randomBytes(len * 2)) {
    if (out.length >= len) break;
    if (b < 248) out += ALNUM[b % 62];
  }
  while (out.length < len) out += ALNUM[crypto.randomInt(62)];
  return out;
}

const md5 = (s) => crypto.createHash('md5').update(s, 'utf8').digest('hex');

/** mcloud-sign signature over the plaintext JSON body. */
export function calcSign(body, ts, nonce) {
  const sorted = [...encodeURIComponent(body)].sort().join('');
  const b64 = Buffer.from(sorted, 'utf8').toString('base64');
  return md5(md5(b64) + md5(`${ts}:${nonce}`)).toUpperCase();
}

export function secInfo(session) {
  return crypto.createHash('sha1').update('fetion.com.cn:' + session, 'utf8').digest('hex').toUpperCase();
}

/** AES-256-CBC wrap: base64(iv || ciphertext). */
export function encodeBody(payload) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', BODY_KEY, iv);
  const enc = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, enc]).toString('base64');
}

export function decryptBody(bytes) {
  const raw = Buffer.from(Buffer.from(bytes).toString('utf8').trim(), 'base64');
  if (raw.length <= 16) throw new Error('登录响应过短');
  const decipher = crypto.createDecipheriv('aes-256-cbc', BODY_KEY, raw.subarray(0, 16));
  return Buffer.concat([decipher.update(raw.subarray(16)), decipher.final()]);
}

/** Decode a login-interface response; the login `data` layer is AES-128-ECB hex. */
export function decodeResponse(bytes, { login = false } = {}) {
  const text = Buffer.from(bytes).toString('utf8');
  const response = text.trimStart().startsWith('{')
    ? JSON.parse(text)
    : JSON.parse(decryptBody(bytes).toString('utf8'));
  if (login && response && typeof response.data === 'string' && response.data) {
    const decipher = crypto.createDecipheriv('aes-128-ecb', DATA_KEY, null);
    const plain = Buffer.concat([
      decipher.update(Buffer.from(response.data, 'hex')),
      decipher.final(),
    ]);
    response.data = JSON.parse(plain.toString('utf8'));
  }
  return response;
}

/** RSA-PKCS1 wrap of the session secret for the mcloud-skey header. */
export function wrapKey(publicKey, secret) {
  const trimmed = String(publicKey || '').trim();
  const key = trimmed.startsWith('-----BEGIN')
    ? crypto.createPublicKey(trimmed)
    : crypto.createPublicKey({ key: Buffer.from(trimmed, 'base64'), format: 'der', type: 'spki' });
  return crypto.publicEncrypt(
    { key, padding: crypto.constants.RSA_PKCS1_PADDING },
    Buffer.from(secret, 'utf8'),
  ).toString('base64');
}

export class QrLoginError extends Error {
  constructor(message, code = '') {
    super(message);
    this.code = String(code || '');
  }
}

const CODE_MESSAGES = {
  '200059541': '等待扫码',
  '200059548': '请在手机上确认登录',
  '200059542': '二维码已失效，请重新扫码登录',
  '200059549': '已取消扫码登录',
  '200059543': '扫码登录失败，请重新扫码',
  '200059545': '扫码登录失败，请重新扫码',
  '200059546': '扫码登录失败，请重新扫码',
  '200059547': '扫码登录失败，请重新扫码',
  '200059554': '需要额外验证，请用浏览器登录完成',
  '200059516': '需要额外验证，请用浏览器登录完成',
  '200059526': '需要额外验证，请用浏览器登录完成',
  '200059537': '需要额外验证，请用浏览器登录完成',
  '200059540': '需要额外验证，请用浏览器登录完成',
  '429999001': '操作过于频繁，请稍后再试',
  '429999006': '当前网络访问异常，无法登录',
};
export const QR_EXTRA_VERIFY_CODES = new Set(['200059554', '200059516', '200059526', '200059537', '200059540']);

/** Map a poll result code to a UI status. */
export function qrStatusForCode(code) {
  const c = String(code || '');
  if (c === '200059541') return 'waiting';
  if (c === '200059548') return 'scanned';
  if (c === '200059542') return 'expired';
  if (c === '200059549') return 'cancelled';
  if (QR_EXTRA_VERIFY_CODES.has(c)) return 'extra-verify';
  return 'failed';
}

function loginHeaders(device) {
  const version = '7.18.3';
  const info = `||9|${version}|chrome|120.0.0.0|${device}||windows 10||zh-CN|||`;
  return {
    accept: 'application/json, text/plain, */*',
    'content-type': 'application/json;charset=UTF-8',
    'mcloud-channel': '1000101',
    'mcloud-client': '10701',
    'mcloud-version': version,
    origin: QR_WEB_ORIGIN,
    referer: 'https://yun.139.com/w/',
    'x-deviceinfo': info,
    'x-huawei-channelsrc': '10000034',
    'x-inner-ntwk': '2',
    'x-m4c-caller': 'PC',
    'x-m4c-src': '10002',
    'inner-hcy-router-https': '1',
    caller: 'web',
    'cms-device': 'default',
    'mcloud-route': '001',
    'x-yun-api-version': 'v1',
    'x-yun-app-channel': '10000034',
    'x-yun-channel-source': '10000034',
    'x-yun-client-info': `${info}dW5kZWZpbmVk||`,
    'x-yun-module-type': '100',
    'x-yun-svc-type': '1',
    'x-svctype': '1',
  };
}

function signTimestamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

/** Unwrap the multi-layer business codes; throws QrLoginError with the code. */
export function responseData(response) {
  let success = response && response.success === true;
  const fields = [
    [response && response.statusCode, '200'],
    [response && response.mcsCode, '0'],
    [response && response.data && response.data.result && response.data.result.resultCode, '0'],
    [response && response.code, '0'],
    [response && response.resultCode, '0'],
  ];
  for (const [field, expected] of fields) {
    if (field === undefined || field === null) continue;
    const code = String(field);
    if (code !== expected && !(expected === '0' && code === '0000')) {
      throw new QrLoginError(CODE_MESSAGES[code] || '登录请求被拒绝', code);
    }
    success = true;
  }
  if (!success || (response && response.success === false)) {
    throw new QrLoginError('登录请求未成功');
  }
  return response.data;
}

/**
 * One QR sign-in session. `start()` fetches the RSA key; `url` is what the QR
 * encodes; `pollOnce()` returns { status, account?, token? } and never throws
 * for ordinary waiting/scanned states.
 */
export class QrLoginSession {
  constructor({ fetchImpl = fetch, webOrigin = QR_WEB_ORIGIN, userOrigin = QR_USER_ORIGIN, now = () => Date.now() } = {}) {
    this.fetchImpl = fetchImpl;
    this.webOrigin = webOrigin;
    this.userOrigin = userOrigin;
    this.now = now;
    this.device = crypto.randomBytes(16).toString('hex');
    this.secret = randomAlnum(16);
    this.session = randomAlnum(16);
    this.wrappedKey = '';
    this.startedAt = 0;
    this.expiresAt = 0;
  }

  get url() {
    return `${QR_WEB_ORIGIN}/w/#/qrcLogin?sID=${this.session}&dID=${this.device}&cType=9`;
  }

  async post(path, body, { timeoutMs = 10000 } = {}) {
    const origin = path === KEY_PATH ? this.webOrigin : this.userOrigin;
    const payload = JSON.stringify(body);
    const ts = signTimestamp(new Date(this.now()));
    const nonce = randomAlnum(16);
    const headers = {
      ...loginHeaders(this.device),
      'mcloud-sign': `${ts},${nonce},${calcSign(payload, ts, nonce)}`,
      'mcloud-skey': this.wrappedKey,
    };
    let wireBody = payload;
    if (path !== KEY_PATH) {
      headers['hcy-cool-flag'] = '1';
      wireBody = encodeBody(payload);
    }
    const res = await this.fetchImpl(origin + path, {
      method: 'POST',
      headers,
      body: wireBody,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!res.ok) throw new QrLoginError(`登录接口 HTTP ${res.status}`);
    let decoded;
    try {
      decoded = decodeResponse(bytes, { login: path === LOGIN_PATH });
    } catch {
      throw new QrLoginError('无法解析登录接口响应');
    }
    return responseData(decoded);
  }

  async start() {
    const data = await this.post(KEY_PATH, { clientCode: '10701', type: 1 }, { timeoutMs: 30000 });
    const publicKey = (data && data.publicKey) || (typeof data === 'string' ? data : '');
    if (!publicKey) throw new QrLoginError('登录响应缺少公钥');
    try {
      this.wrappedKey = wrapKey(publicKey, this.secret);
    } catch {
      throw new QrLoginError('无法封装登录会话密钥');
    }
    this.startedAt = this.now();
    this.expiresAt = this.startedAt + QR_TTL_MS;
    return { url: this.url, expiresAt: this.expiresAt };
  }

  async pollOnce() {
    if (this.expiresAt && this.now() >= this.expiresAt) {
      return { status: 'expired', message: CODE_MESSAGES['200059542'] };
    }
    const body = {
      msisdn: '', random: '', dycpwd: this.session,
      cpid: 292, clienttype: 670, version: 'mCloud_4.3.0_536',
      pintype: 21, secinfo: secInfo(this.session),
      loginMode: '0', extInfo: {},
    };
    let data;
    try {
      data = await this.post(LOGIN_PATH, body, { timeoutMs: 10000 });
    } catch (e) {
      if (e instanceof QrLoginError && e.code) {
        return { status: qrStatusForCode(e.code), code: e.code, message: e.message };
      }
      throw e;
    }
    const account = data && typeof data.account === 'string' && data.account && !data.account.includes(':')
      ? data.account : '';
    const token = data && typeof data.token === 'string' && data.token ? data.token : '';
    if (!account || !token) throw new QrLoginError('登录响应缺少账号或凭据');
    return { status: 'confirmed', account, token };
  }

  /**
   * Poll until confirmed / terminal status / expiry. Transient network errors
   * retry a few times inside the same session, mirroring the web client.
   * onStatus(status) fires on every observed status change.
   */
  async wait({ onStatus, intervalMs = QR_POLL_MS, sleepImpl } = {}) {
    const sleep = sleepImpl || ((ms) => new Promise((r) => setTimeout(r, ms)));
    let lastStatus = '';
    let transient = 0;
    for (;;) {
      let result;
      try {
        result = await this.pollOnce();
        transient = 0;
      } catch (e) {
        transient += 1;
        if (transient > 3) throw new QrLoginError('查询扫码状态时网络连接失败');
        await sleep(intervalMs);
        continue;
      }
      if (result.status !== lastStatus) {
        lastStatus = result.status;
        if (onStatus) { try { onStatus(result.status); } catch {} }
      }
      if (result.status === 'confirmed') return result;
      if (result.status !== 'waiting' && result.status !== 'scanned') return result;
      if (this.now() >= this.expiresAt) return { status: 'expired', message: CODE_MESSAGES['200059542'] };
      await sleep(intervalMs);
    }
  }
}

/** Basic credential string for a confirmed QR login: base64("pc:<account>:<token>"). */
export function pcAuthorization(account, token) {
  return 'Basic ' + Buffer.from(`pc:${account}:${token}`, 'utf8').toString('base64');
}
