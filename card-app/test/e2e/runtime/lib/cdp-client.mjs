export const validateCdpUrl = value => {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('cdp-url must be a ws:// or wss:// browser endpoint; remove any CDP_URL= prefix');
  }
  if (!['ws:', 'wss:'].includes(parsed.protocol)) {
    throw new Error('cdp-url must use ws:// or wss://, not a page URL');
  }
  return parsed.href;
};

export const isCdpConnectionError = error =>
  ['CDP_TIMEOUT', 'CDP_CLOSED', 'CDP_CONNECTION'].includes(error?.code);

export const matchesExpectedTarget = (actualUrl, expectedUrl) => {
  if (!expectedUrl) return true;
  try {
    const actual = new URL(actualUrl);
    const expected = new URL(expectedUrl);
    const expectedCid = expected.searchParams.get('cid');
    const isFeed = /^\/ability\/feed-card\/preview\/?$/u.test(expected.pathname);
    return actual.origin === expected.origin && actual.pathname === expected.pathname &&
      (!expectedCid || actual.searchParams.get('cid') === expectedCid) &&
      (!isFeed || (actual.searchParams.get('preview_scene') || 'feed') ===
        (expected.searchParams.get('preview_scene') || 'feed'));
  } catch {
    return actualUrl === expectedUrl;
  }
};

const RPC_TIMEOUT_MS = 5000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export class CdpClient {
  constructor(url, onEvent = () => {}, { timeoutMs, onClose = () => {} } = {}) {
    if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)) {
      throw new Error('CDP timeoutMs must be an integer from 1 to 120000');
    }
    this.url = validateCdpUrl(url);
    this.socket = new WebSocket(this.url);
    this.nextId = 1;
    this.pending = new Map();
    this.onEvent = onEvent;
    this.onClose = onClose;
    this.closed = false;
    this.deadline = timeoutMs === undefined ? Infinity : Date.now() + timeoutMs;
    this.operationTimer = timeoutMs === undefined ? null : setTimeout(() => {
      this.close(this.error('CDP operation budget timed out; stop browser retries and retain blocked', 'CDP_TIMEOUT',
        { budgetExhausted: true }));
    }, timeoutMs);
    this.socket.addEventListener('close', () => {
      this.close(this.error('CDP connection closed', 'CDP_CLOSED'));
    });
    this.socket.addEventListener('error', () => {
      this.close(this.error('Could not connect to CDP browser endpoint', 'CDP_CONNECTION'));
    });
  }

  // budgetExhausted marks timeouts cut short by the caller's overall deadline, not a full unanswered RPC window.
  error(message, code, details = {}) {
    return Object.assign(new Error(message), { code, ...details });
  }

  timerFor(createError) {
    const remaining = this.deadline - Date.now();
    const budgetExhausted = remaining < RPC_TIMEOUT_MS;
    const timeoutError = () => Object.assign(createError(), budgetExhausted ? { budgetExhausted } : {});
    return [Math.max(1, Math.min(RPC_TIMEOUT_MS, remaining)), timeoutError];
  }

  async connect() {
    this.socket.addEventListener('message', event => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        this.close(this.error('Invalid CDP response', 'CDP_CONNECTION'));
        return;
      }
      const pending = this.pending.get(message.id);
      if (!pending) {
        this.onEvent(message);
        return;
      }
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
    await new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        this.socket.removeEventListener('open', opened);
        this.rejectConnect = null;
        if (error) reject(error);
        else resolve();
      };
      const opened = () => finish(this.closed ? this.closeReason : undefined);
      const [delay, timeoutError] = this.timerFor(() => this.error('Timed out connecting to CDP', 'CDP_TIMEOUT'));
      const timer = setTimeout(() => this.close(timeoutError()), delay);
      this.rejectConnect = finish;
      this.socket.addEventListener('open', opened, { once: true });
      if (this.closed) finish(this.closeReason);
      else if (WebSocket.OPEN !== undefined && this.socket.readyState === WebSocket.OPEN) opened();
    });
  }

  call(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(this.closeReason);
    if (Date.now() >= this.deadline) {
      const error = this.error('CDP operation budget timed out; stop browser retries and retain blocked', 'CDP_TIMEOUT',
        { budgetExhausted: true });
      this.close(error);
      return Promise.reject(error);
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const [delay, timeoutError] = this.timerFor(() =>
        this.error(`Timed out calling ${method}; stop browser retries and retain blocked`, 'CDP_TIMEOUT'));
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const error = timeoutError();
        reject(error);
        this.close(error);
      }, delay);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      } catch {
        this.close(this.error(`Could not send CDP command ${method}`, 'CDP_CONNECTION'));
      }
    });
  }

  close(reason = this.error('CDP connection closed', 'CDP_CLOSED')) {
    if (this.closed) return;
    this.closed = true;
    this.closeReason = reason;
    clearTimeout(this.operationTimer);
    this.rejectConnect?.(reason);
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.pending.clear();
    try {
      this.socket.close();
    } catch {}
    this.onClose(reason);
  }
}

// A sandbox resume restarts Chrome with a new browser GUID on the same port; a saved ws:// address then refuses.
export const discoverBrowserCdpUrl = async (staleUrl, { timeoutMs = 2000 } = {}) => {
  const stale = new URL(validateCdpUrl(staleUrl));
  if (!LOOPBACK_HOSTS.has(stale.hostname) || !stale.pathname.startsWith('/devtools/browser/')) return '';
  const origin = `${stale.protocol === 'wss:' ? 'https:' : 'http:'}//${stale.host}`;
  try {
    const response = await fetch(`${origin}/json/version`, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (response.status !== 200) return '';
    const discovered = new URL(validateCdpUrl((await response.json())?.webSocketDebuggerUrl));
    if (!LOOPBACK_HOSTS.has(discovered.hostname) || discovered.port !== stale.port ||
      discovered.protocol !== stale.protocol || !discovered.pathname.startsWith('/devtools/browser/')) return '';
    return discovered.href === stale.href ? '' : discovered.href;
  } catch {
    return '';
  }
};

export const samePreviewPage = (actualUrl, expectedUrl) => {
  try {
    const actual = new URL(actualUrl);
    const expected = new URL(expectedUrl);
    return matchesExpectedTarget(actual.href, expected.href) &&
      actual.searchParams.get('cid') === expected.searchParams.get('cid');
  } catch {
    return false;
  }
};

export const validateBrowserSession = async (client, session) => {
  const stale = message => Object.assign(new Error(`${message}; use pcsdk open with a new --session, do not replay the previous action`),
    { code: 'SESSION_STALE' });
  if (session.ok !== true || session.sessionOpen !== true || session.cleanupDeferred === true) {
    throw stale('The capture session is failed, closed or blocked');
  }
  if (client.url !== validateCdpUrl(session.cdpUrl)) throw stale('Browser address changed');
  const { targetInfos = [] } = await client.call('Target.getTargets');
  const urls = [session.previewUrl, session.landingPreviewUrl].filter(Boolean);
  const pages = targetInfos.filter(target => target.type === 'page' &&
    (!session.ownedTabId || target.targetId === session.ownedTabId) &&
    urls.some(url => samePreviewPage(target.url, url)));
  if (pages.length !== 1) throw stale('The owned preview tab is missing, ambiguous or belongs to another CID');
};

export const connectCdpClient = async (url, onEvent, { onClose = () => {}, browserSession, ...options } = {}) => {
  let connected = false;
  const guarded = { ...options, onClose: reason => { if (connected) onClose(reason); } };
  const client = new CdpClient(url, onEvent, guarded);
  try {
    await client.connect();
    if (browserSession) await validateBrowserSession(client, browserSession);
    connected = true;
    return client;
  } catch (error) {
    client.close();
    if (browserSession) {
      if (error.code === 'CDP_CONNECTION') {
        const discovered = await discoverBrowserCdpUrl(url);
        if (discovered) throw Object.assign(new Error('Browser restarted (CDP address changed); use pcsdk open with a new ' +
          '--session, do not replay the previous action'), { code: 'SESSION_STALE' });
      }
      throw error;
    }
    if (error.code !== 'CDP_CONNECTION') throw error;
    const cdpUrl = await discoverBrowserCdpUrl(url);
    if (!cdpUrl) throw error;
    const remaining = options.timeoutMs === undefined ? undefined : Math.max(1, client.deadline - Date.now());
    const rebound = new CdpClient(cdpUrl, onEvent, { ...guarded, ...(remaining ? { timeoutMs: remaining } : {}) });
    await rebound.connect();
    connected = true;
    rebound.addressChanged = { previousCdpUrl: client.url, cdpUrl };
    return rebound;
  }
};

export const addressReceipt = client => client?.addressChanged
  ? { addressChanged: true, cdpUrl: client.addressChanged.cdpUrl, previousCdpUrl: client.addressChanged.previousCdpUrl }
  : {};

export const BROWSER_RESTARTED_HINT = 'Browser restarted (CDP address changed) and the preview page is gone; ' +
  'run pcsdk open with a new --session; do not reuse the old cdpUrl or frame';

// Keeps identity (origin, pathname, cid, page entry, scene) and drops other query values that may carry tokens.
export const summarizePageUrl = value => {
  try {
    const url = new URL(value);
    const kept = ['cid', 'entry', 'preview_scene'].filter(name => url.searchParams.has(name))
      .map(name => `${name}=${url.searchParams.get(name)}`);
    return `${url.origin}${url.pathname}${kept.length ? `?${kept.join('&')}` : ''}`.slice(0, 200);
  } catch {
    return String(value ?? '').split(/[?#]/u)[0].slice(0, 200);
  }
};

export const describeOpenPages = targetInfos =>
  targetInfos.filter(target => target.type === 'page').slice(0, 5)
    .map(target => summarizePageUrl(target.url)).join(', ') || 'none';

export const attachPage = async (client, expectedUrl, targetId = '') => {
  const expected = new URL(expectedUrl);
  const { targetInfos = [] } = await client.call('Target.getTargets');
  const pages = targetInfos.filter(target => {
    if (target.type !== 'page' || (targetId && target.targetId !== targetId)) return false;
    try {
      const actual = new URL(target.url);
      return matchesExpectedTarget(actual.href, expected.href);
    } catch {
      return false;
    }
  });
  if (pages.length !== 1) {
    if (pages.length === 0 && client.addressChanged) throw new Error(BROWSER_RESTARTED_HINT);
    throw new Error(pages.length === 0
      ? `Target preview page is not open; navigate this session back to the full expected URL before inject/observe; use a page target, not documents[].frameId; open pages: ${describeOpenPages(targetInfos)}`
      : `Expected one page target, found ${pages.length}; select the owned tab or pass pageTargets[].targetId where supported, not documents[].frameId`);
  }
  const target = pages[0];
  const { sessionId } = await client.call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  return { sessionId, target };
};
