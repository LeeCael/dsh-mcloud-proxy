/**
 * Minimal Chrome DevTools Protocol client over the runtime's built-in WebSocket.
 * No third-party dependency: DSH runs on Node >= 22, where WebSocket is global.
 */
export class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  get open() {
    return !!this.ws && this.ws.readyState === 1;
  }

  connect(timeoutMs = 10000) {
    if (typeof WebSocket !== 'function') {
      return Promise.reject(new Error('当前运行时没有内置 WebSocket（需要 Node 22+）'));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error('CDP WebSocket 连接超时'));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('message', (event) => this._onMessage(event));
      ws.addEventListener('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('CDP WebSocket 连接失败'));
      });
      ws.addEventListener('close', () => {
        for (const { reject: rj, timer: t } of this.pending.values()) {
          clearTimeout(t);
          rj(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
        this.emit('_closed');
      });
    });
  }

  _onMessage(event) {
    let msg;
    try {
      const raw = typeof event.data === 'string'
        ? event.data
        : (typeof Buffer !== 'undefined' && Buffer.isBuffer(event.data))
          ? event.data.toString('utf8')
          : new TextDecoder().decode(event.data);
      msg = JSON.parse(raw);
    } catch { return; }
    if (msg.id !== undefined) {
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.error) waiter.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else waiter.resolve(msg.result);
      return;
    }
    if (msg.method) this.emit(msg.method, msg.params || {});
  }

  on(event, listener) {
    let set = this.listeners.get(event);
    if (!set) { set = new Set(); this.listeners.set(event, set); }
    set.add(listener);
    return () => set.delete(listener);
  }

  emit(event, params) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try { Promise.resolve(listener(params)).catch(() => {}); } catch {}
    }
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (!this.open) return Promise.reject(new Error('CDP 未连接'));
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 调用超时: ' + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.ws.send(JSON.stringify({ id, method, params })); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  close() {
    try { this.ws && this.ws.close(); } catch {}
  }
}
