// Page-side buffer for the console of an interest-card preview.
//
// The preview page posts its console stream to its parent window: PREVIEW_CONSOLE / console-log
// ({level, args:[{type,value,preview}], timestamp, appType}), runtime `error` ({errorType, message}) and
// VITE_ERROR ({hasError, error:{message,id}}). pc-sdk reports runtime errors of card/landing code
// through this stream, not as page exceptions. Opened directly in a browser the preview page is the top window,
// so "post to parent" lands on itself: the collector records exactly those self-posted messages.
// The landing page does not post its #miniapp-service console when it has no parent, so the collector reads that
// same-origin frame directly and stores the same record shape (appType microapp).
// The buffer lives in the page, so it survives agent-browser daemon restarts and session re-attaches.

export const PREVIEW_CONSOLE_BUFFER = '__ICB_PREVIEW_CONSOLE__';

export function installPreviewConsoleCollector(bufferName, limit) {
  const existing = window[bufferName];
  if (existing && Array.isArray(existing.entries)) return { armedAt: existing.armedAt, alreadyArmed: true };
  const state = { armedAt: Date.now(), epoch: `${Date.now()}-${Math.random().toString(36).slice(2)}`, entries: [], dropped: 0, sequence: 0 };
  window[bufferName] = state;
  const record = entry => {
    state.entries.push({ ...entry, sequence: ++state.sequence });
    if (state.entries.length > limit) { state.entries.shift(); state.dropped += 1; }
  };
  const level = value => (['info', 'warn', 'error', 'debug'].includes(value) ? value : 'log');
  // Same parsing as the preview console: console messages, runtime errors and compile errors.
  const parse = data => {
    if (!data || typeof data !== 'object') return null;
    const nested = data.payload && typeof data.payload === 'object' ? data.payload : {};
    const appType = typeof nested.appType === 'string' ? nested.appType : typeof data.appType === 'string' ? data.appType : undefined;
    if (data.type === 'PREVIEW_CONSOLE' || data.type === 'console-log') {
      const args = nested.args ?? data.message;
      return { level: level(nested.level ?? data.level), args: Array.isArray(args) ? args : args === undefined ? [] : [args],
        timestamp: typeof (nested.timestamp ?? data.timestamp) === 'number' ? (nested.timestamp ?? data.timestamp) : Date.now(), appType };
    }
    if (data.type === 'PC_SDK_OPEN_CARD_CONSOLE' && ['frame', 'service'].includes(data.source) &&
        ['log', 'info', 'warn', 'error', 'debug'].includes(data.level) && Array.isArray(data.args)) {
      return { level: data.level, args: data.args.map(serializeArg), source: `pcsdk-${data.source}`, timestamp: Date.now() };
    }
    if (data.type === 'PC_SDK_PREVIEW_STARTUP_ERROR' && typeof data.code === 'string' &&
        typeof data.message === 'string') {
      return { level: 'error', args: [data.code, data.message], source: 'pcsdk-startup', timestamp: Date.now() };
    }
    if (data.type === 'error') {
      return { level: 'error', args: [typeof data.message === 'string' ? data.message : '运行时错误'], timestamp: Date.now(), appType };
    }
    if (data.type === 'VITE_ERROR' && data.hasError === true) {
      const error = data.error && typeof data.error === 'object' ? data.error : {};
      return { level: 'error', args: [[error.message, error.id].filter(value => typeof value === 'string' && value).join('\n') || '编译错误'],
        timestamp: Date.now(), appType };
    }
    return null;
  };
  window.addEventListener('message', event => {
    if (event.source !== window) {
      if (!['PC_SDK_OPEN_CARD_CONSOLE', 'PC_SDK_PREVIEW_STARTUP_ERROR'].includes(event.data?.type)) return;
      const frames = document.querySelectorAll?.('#opencard-preview-iframe, #miniapp-service, iframe[id^="miniapp-frame-"]') ?? [];
      if (![...frames].some(frame => frame.contentWindow === event.source)) return;
    }
    const entry = parse(event.data);
    if (entry) record(entry);
  }, true);

  // Landing: serialize #miniapp-service console calls into the same {type, value, preview} argument shape.
  const MAX_PREVIEW = 1000;
  const truncate = text => (text.length <= MAX_PREVIEW ? text : `${text.slice(0, MAX_PREVIEW)}...`);
  const isError = value => Boolean(value) && typeof value === 'object' &&
    (value instanceof Error || /Error$/.test(Object.prototype.toString.call(value).slice(8, -1))) && 'message' in value;
  const serializeArg = arg => {
    if (arg === null || ['string', 'number', 'boolean'].includes(typeof arg)) {
      return { type: arg === null ? 'null' : typeof arg, value: arg, preview: truncate(String(arg)) };
    }
    if (arg === undefined) return { type: 'undefined', value: '[undefined]', preview: '[undefined]' };
    if (typeof arg === 'function') return { type: 'function', value: `[Function ${arg.name || 'anonymous'}]`, preview: `[Function ${arg.name || 'anonymous'}]` };
    if (isError(arg)) {
      const value = { __type: Object.prototype.toString.call(arg).slice(8, -1), name: arg.name || 'Error', message: arg.message || '', stack: arg.stack };
      return { type: 'error', value, preview: truncate(JSON.stringify(value)) };
    }
    let preview;
    try { preview = JSON.stringify(arg); } catch { preview = String(arg); }
    return { type: Array.isArray(arg) ? 'array' : 'object', value: null, preview: truncate(String(preview)) };
  };
  const patched = new WeakSet();
  const wrapped = new WeakSet();
  const watched = new WeakSet();
  const patchService = () => {
    if (window.parent !== window) return;
    const frame = document.getElementById('miniapp-service');
    if (frame && !watched.has(frame)) {
      watched.add(frame);
      frame.addEventListener?.('load', patchService);
    }
    let win;
    let serviceDocument;
    try { win = frame && frame.contentWindow; if (win) { void win.console; serviceDocument = win.document || win; } } catch { return; }
    if (!win || patched.has(serviceDocument)) return;
    patched.add(serviceDocument);
    const emit = (levelName, args) => {
      try { record({ level: levelName, args: args.map(serializeArg), timestamp: Date.now(), appType: 'microapp' }); } catch {}
    };
    for (const levelName of ['log', 'info', 'warn', 'error', 'debug']) {
      const original = win.console[levelName] || win.console.log;
      if (typeof original !== 'function' || wrapped.has(original)) continue;
      win.console[levelName] = function patchedConsole(...args) {
        emit(levelName, args);
        return original.apply(this, args);
      };
      wrapped.add(win.console[levelName]);
    }
    // The service preload hides window.addEventListener; EventTarget.prototype still reaches the window.
    const listen = (type, handler) => {
      try { EventTarget.prototype.addEventListener.call(win, type, handler, true); } catch {}
    };
    listen('error', event => {
      if (event.target && event.target !== win) {
        emit('error', ['Resource failed to load', { tagName: String(event.target.tagName || 'unknown').toLowerCase(), url: event.target.src || event.target.href || '' }]);
      } else {
        emit('error', event.error ? [event.error] : [event.message, `at ${event.filename}:${event.lineno}:${event.colno}`]);
      }
    });
    listen('unhandledrejection', event => emit('error', ['Uncaught (in promise)', event.reason]));
  };
  patchService();
  const watch = () => {
    patchService();
    if (typeof MutationObserver === 'function' && document.documentElement) {
      new MutationObserver(patchService).observe(document.documentElement, { childList: true, subtree: true });
    }
  };
  if (document.documentElement) watch();
  else document.addEventListener('DOMContentLoaded', watch, { once: true });
  return { armedAt: state.armedAt, alreadyArmed: false };
}

export const collectorExpression = (limit = 1000) =>
  `(${installPreviewConsoleCollector.toString()})(${JSON.stringify(PREVIEW_CONSOLE_BUFFER)}, ${Number(limit)})`;

export const readCollectorExpression = (limit = 1000) =>
  `(() => { const armed = ${collectorExpression(limit)}; const state = window[${JSON.stringify(PREVIEW_CONSOLE_BUFFER)}];` +
  ' return { ...armed, epoch: state.epoch, sequence: state.sequence, dropped: state.dropped, entries: state.entries.slice() }; })()';

// Renders one argument the way the preview console shows it.
export const formatConsoleArg = arg => {
  if (arg && typeof arg === 'object' && 'type' in arg && 'value' in arg) {
    if (arg.preview && !['object', 'array', 'error'].includes(arg.type)) return String(arg.preview);
    switch (arg.type) {
      case 'undefined': case 'null': case 'function': case 'symbol': case 'regexp':
        return String(arg.value);
      case 'error':
        return arg.value?.stack || (arg.value?.message
          ? `${arg.value.name || 'Error'}: ${arg.value.message}` : arg.preview || String(arg.value));
      case 'object': case 'array':
        return arg.preview || (Array.isArray(arg.value) ? 'Array' : 'Object');
      default:
        return String(arg.value);
    }
  }
  if (typeof arg === 'string') return arg;
  if (Array.isArray(arg)) return 'Array';
  if (arg && typeof arg === 'object') return 'Object';
  try { return JSON.stringify(arg, null, 2); } catch { return String(arg); }
};

export const formatEntry = entry => ({
  level: entry.level, text: (entry.args ?? []).map(formatConsoleArg).join(' '), timestamp: entry.timestamp,
  ...(entry.appType ? { appType: entry.appType } : {}),
  ...(entry.source ? { source: entry.source } : {}),
});

// The Feed host also echoes every forwarded message in its own console; recover entries from those echoes
// when the page buffer was armed too late to see them.
export const parseRelayLine = text => {
  const match = String(text).match(/^Forwarding message from widget iframe to parent:\s*(\{[\s\S]*\})\s*$/u);
  if (!match) return null;
  let data;
  try { data = JSON.parse(match[1]); } catch { return null; }
  if (data?.type !== 'PREVIEW_CONSOLE' && data?.type !== 'console-log') return null;
  const nested = data.payload ?? {};
  const args = nested.args ?? data.message;
  return { level: ['info', 'warn', 'error', 'debug'].includes(nested.level ?? data.level) ? (nested.level ?? data.level) : 'log',
    args: Array.isArray(args) ? args : args === undefined ? [] : [args],
    timestamp: Number(nested.timestamp ?? data.timestamp) || 0, appType: nested.appType ?? data.appType,
    url: typeof nested.url === 'string' ? nested.url : '' };
};
