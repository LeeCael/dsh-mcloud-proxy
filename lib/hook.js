/**
 * Runs in the page's main world via Page.addScriptToEvaluateOnNewDocument.
 * It observes only what the page itself already uses:
 *   - the Authorization: Basic … request header on fetch / XHR
 *   - token / authToken fields inside a login JSON response
 * It sends what it saw to the local plugin through the CDP binding __mcloudReport.
 * It does not read passwords, cookies, or unrelated storage.
 */
export const BINDING_NAME = '__mcloudReport';

export const HOOK_SOURCE = String.raw`
(() => {
  'use strict';
  try { if (window.top !== window) return; } catch (e) { return; }
  if (window.__mcloudDshHook) return;
  window.__mcloudDshHook = true;
  const seen = new Set();
  function send(o) {
    try {
      const s = JSON.stringify(o);
      if (seen.has(s)) return;
      seen.add(s);
      if (typeof window.__mcloudReport === 'function') window.__mcloudReport(s);
    } catch (e) {}
  }
  function isBasic(v) { return typeof v === 'string' && /^Basic\s+[A-Za-z0-9+/=]{16,}$/.test(v.trim()); }
  function isTok(v) { return typeof v === 'string' && v.length > 16 && v.length < 4096 && v.indexOf('|') > 0; }
  function isYunUrl(u) {
    try { const h = new URL(u, location.href).hostname; return h === 'yun.139.com' || h.endsWith('.yun.139.com'); } catch (e) { return false; }
  }
  function pageOriginOk() {
    try { return location.protocol === 'https:' && (location.hostname === 'yun.139.com' || location.hostname.endsWith('.yun.139.com')); } catch (e) { return false; }
  }
  function phone() {
    try {
      const inputs = document.querySelectorAll('input');
      for (let i = 0; i < inputs.length; i++) {
        const v = inputs[i].value || '';
        if (/^1[3-9]\d{9}$/.test(v)) return v;
      }
      const s = localStorage.getItem('__mcPhone') || localStorage.getItem('simplifyAccount') || '';
      if (/^1[3-9]\d{9}$/.test(s)) return s;
    } catch (e) {}
    return '';
  }
  function reportAuth(authorization, source, url) {
    if (!isBasic(authorization)) return;
    if (!pageOriginOk()) return;
    let ok = false;
    try { ok = isYunUrl(url); } catch (e) {}
    if (!ok) {
      try { ok = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(location.href); } catch (e) {}
    }
    if (!ok) return;
    send({ kind: 'authorization', authorization: String(authorization).trim(), source, pageUrl: location.href });
  }
  function headerValue(headers, name) {
    if (!headers) return '';
    try {
      if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.get(name) || '';
      if (Array.isArray(headers)) {
        for (const pair of headers) if (Array.isArray(pair) && String(pair[0]).toLowerCase() === name) return pair[1];
        return '';
      }
      for (const k of Object.keys(headers)) if (k.toLowerCase() === name) return headers[k];
    } catch (e) {}
    return '';
  }
  function scan(o, d) {
    if (!o || typeof o !== 'object' || d > 4) return;
    try {
      if (isTok(o.token)) { send({ kind: 'token', token: o.token, account: phone(), userDomainId: typeof o.userDomainId === 'string' ? o.userDomainId : '' }); }
      else if (isTok(o.authToken)) { send({ kind: 'token', token: o.authToken, account: phone(), userDomainId: typeof o.userDomainId === 'string' ? o.userDomainId : '' }); }
    } catch (e) {}
    let keys = [];
    try { keys = Object.keys(o); } catch (e) { return; }
    for (const k of keys) {
      try { const v = o[k]; if (v && typeof v === 'object') scan(v, d + 1); } catch (e) {}
    }
  }
  const TOKEN_HINT = /"(?:auth)?token"\s*:/i;
  const nativeParse = JSON.parse;
  function scanText(text) {
    try {
      if (typeof text !== 'string' || text.length > 300000 || !TOKEN_HINT.test(text)) return;
      scan(nativeParse.call(JSON, text), 0);
    } catch (e) {}
  }
  JSON.parse = function (text, reviver) {
    const out = nativeParse.apply(this, arguments);
    scanText(text);
    return out;
  };
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || location.href;
        const h = init && init.headers !== undefined ? init.headers : (input && input.headers);
        const v = headerValue(h, 'authorization');
        if (isBasic(v)) reportAuth(v, 'fetch', url);
      } catch (e) {}
      const pending = nativeFetch.apply(this, arguments);
      try {
        const inputUrl = typeof input === 'string' ? input : (input && input.url) || '';
        if (inputUrl && isYunUrl(inputUrl) && pending && typeof pending.then === 'function') {
          pending.then((res) => {
            try {
              if (!res || !res.ok) return;
              const ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
              if (!/json|javascript|text\/plain/i.test(ct)) return;
              res.clone().text().then(scanText, () => {});
            } catch (e) {}
          }, () => {});
        }
      } catch (e) {}
      return pending;
    };
  }
  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const nativeOpen = XHR.prototype.open;
    const nativeSet = XHR.prototype.setRequestHeader;
    XHR.prototype.open = function (method, url) {
      try { this.__mcloudUrl = new URL(url, location.href).href; } catch (e) {}
      return nativeOpen.apply(this, arguments);
    };
    XHR.prototype.setRequestHeader = function (name, value) {
      try {
        if (String(name).toLowerCase() === 'authorization' && isBasic(value)) {
          reportAuth(value, 'xhr', this.__mcloudUrl || location.href);
        }
      } catch (e) {}
      return nativeSet.apply(this, arguments);
    };
    const nativeSend = XHR.prototype.send;
    XHR.prototype.send = function () {
      try {
        if (!this.__mcloudScanBound) {
          this.__mcloudScanBound = true;
          this.addEventListener('load', () => {
            try {
              if (this.responseType && this.responseType !== 'text') return;
              scanText(this.responseText);
            } catch (e) {}
          });
        }
      } catch (e) {}
      return nativeSend.apply(this, arguments);
    };
  }
})();
`;
