'use strict';

const DEFAULT_PORT = 9333;

class CDPClient {
  constructor(wsUrl) {
    if (typeof WebSocket === 'undefined') {
      throw new Error('需要 Node.js 22+ 内置 WebSocket，或自行 polyfill 全局 WebSocket');
    }
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
  }

  static async connect(wsUrl) {
    const client = new CDPClient(wsUrl);
    await client.open();
    return client;
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 8000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws.addEventListener('error', event => {
        clearTimeout(timer);
        reject(new Error('CDP WebSocket 错误: ' + (event.message || '未知')));
      }, { once: true });
      ws.addEventListener('message', event => this._onMessage(event.data));
      ws.addEventListener('close', () => {
        for (const { reject: fail } of this.pending.values()) fail(new Error('CDP 连接已关闭'));
        this.pending.clear();
      });
    });
  }

  _onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method) {
      const list = this.handlers.get(msg.method) || [];
      for (const fn of list) {
        try {
          fn(msg.params, msg.sessionId);
        } catch (err) {
          console.error('[CDP 事件处理失败]', msg.method, err.message);
        }
      }
    }
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
    return this;
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(message));
    });
  }

  close() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.close();
  }

  get connected() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }
}

async function getVersion(port = DEFAULT_PORT) {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`);
  if (!res.ok) throw new Error(`调试端口 ${port} 返回 HTTP ${res.status}`);
  return res.json();
}

async function getTargets(port = DEFAULT_PORT) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) throw new Error(`调试端口 ${port} 返回 HTTP ${res.status}`);
  return res.json();
}

function isScriptableTarget(target) {
  return target && (target.type === 'page' || target.type === 'iframe' || target.type === 'webview');
}

/**
 * 把脚本注入所有现有页面以及之后新建的页面/iframe。
 * 不修改磁盘上的 app.asar，也不触碰代码签名。
 */
async function injectAll(client, script) {
  const scriptIds = new Map();
  const sessions = new Set();
  let closed = false;

  async function prepareSession(sessionId) {
    if (closed || !sessionId || sessions.has(sessionId)) return;
    sessions.add(sessionId);
    try {
      await client.send('Runtime.enable', {}, sessionId);
      await client.send('Page.enable', {}, sessionId);
      const added = await client.send('Page.addScriptToEvaluateOnNewDocument', { source: script }, sessionId);
      scriptIds.set(sessionId, added.identifier);
      await client.send('Runtime.evaluate', {
        expression: script,
        includeCommandLineAPI: false,
        returnByValue: false,
        awaitPromise: false
      }, sessionId);
    } catch (err) {
      // 关闭过程中的 in-flight 注入属于正常收尾，不刷错误日志。
      if (!closed) console.error(`[注入失败] session=${sessionId || 'browser'} ${err.message}`);
    }
  }

  client.on('Target.attachedToTarget', async ({ sessionId, targetInfo }) => {
    if (closed) return;
    if (isScriptableTarget(targetInfo)) await prepareSession(sessionId);
  });

  await client.send('Target.setDiscoverTargets', { discover: true });
  await client.send('Target.setAutoAttach', {
    autoAttach: true,
    flatten: true,
    waitForDebuggerOnStart: false
  });

  const { targetInfos } = await client.send('Target.getTargets');
  for (const target of targetInfos) {
    if (!isScriptableTarget(target)) continue;
    try {
      const { sessionId } = await client.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      await prepareSession(sessionId);
    } catch (err) {
      console.error(`[附加失败] ${target.url || target.targetId}: ${err.message}`);
    }
  }

  return {
    sessions,
    async remove() {
      closed = true;
      for (const sessionId of sessions) {
        try {
          await client.send('Runtime.evaluate', {
            expression: 'window.__AGY_ZH_BRIDGE__ && window.__AGY_ZH_BRIDGE__.destroy()'
          }, sessionId);
        } catch {}
        const identifier = scriptIds.get(sessionId);
        if (identifier) {
          try {
            await client.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }, sessionId);
          } catch {}
        }
      }
    },
    close() {
      closed = true;
    }
  };
}

module.exports = { CDPClient, DEFAULT_PORT, getVersion, getTargets, injectAll, isScriptableTarget };
