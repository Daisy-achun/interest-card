// Detailed console of an interest-card preview over CDP: every frame, full stacks, network failures.
import { addressReceipt, attachPage, connectCdpClient, isCdpConnectionError, summarizePageUrl } from './cdp-client.mjs';
import { summarizeDocumentUrl } from './inspect-preview-state.mjs';
import { formatEntry, parseRelayLine } from './preview-console-collector.mjs';

const frameKind = (url, name) => {
  if (name === 'miniapp-service' || /miniapp-service/.test(name)) return 'service';
  if (/^miniapp-frame-/.test(name) || (url.startsWith('blob:') && /#path=/.test(url))) return 'render';
  if (/\/card_preview\//.test(url)) return 'card-web';
  if (url.startsWith('blob:')) return 'service';
  return 'host';
};

const HOST_NOISE = [
  /^Forwarding message from widget iframe to parent:/u, /^\[feed-preview-auth\]/u, /^web-component \S+ has been register/u,
  /Download the React DevTools/u, /requires 'Trusted(HTML|ScriptURL)' assignment/u,
];

const remoteText = arg => {
  if (!arg) return '';
  if (arg.type === 'string') return arg.value;
  if ('value' in arg && arg.type !== 'object') return String(arg.value);
  if (arg.type === 'undefined') return 'undefined';
  if (arg.subtype === 'error') return arg.description || 'Error';
  if (arg.preview?.properties) {
    const props = arg.preview.properties.map(prop => `${prop.name}: ${prop.value ?? prop.type}`).join(', ');
    return arg.subtype === 'array' ? `[${props}]` : `{${props}}`;
  }
  return arg.description ?? arg.className ?? arg.type;
};

const formatStack = stackTrace => (stackTrace?.callFrames ?? []).slice(0, 12)
  .map(frame => `at ${frame.functionName || '<anonymous>'} (${summarizeDocumentUrl(frame.url)}:${frame.lineNumber + 1}:${frame.columnNumber + 1})`)
  .join('\n');

export const tracePreviewConsole = async (cdpUrl, expectedUrl, {
  reload = false, durationMs = 8000, limit = 200, includeHost = false, reloadFeed, pageTargetId = '', browserSession,
} = {}) => {
  if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 60000) throw new Error('durationMs must be an integer from 1 to 60000');
  if (!Number.isInteger(limit) || limit < 1 || limit > 2000) throw new Error('limit must be an integer from 1 to 2000');
  const entries = [];
  const frames = new Map();
  const contexts = new Map();
  const sessions = new Set();
  const requests = new Map();
  const observationErrors = [];
  const startedAt = Date.now();
  let dropped = 0;
  let client;
  const frameOf = (sessionId, frameId) => frames.get(`${sessionId}:${frameId}`) ?? frames.get(frameId) ?? { kind: 'host', url: '' };
  const add = (entry, frame) => {
    if (!includeHost && frame.kind === 'host' && HOST_NOISE.some(pattern => pattern.test(entry.text))) return;
    entries.push({ ...entry, frame: frame.kind, frameUrl: summarizeDocumentUrl(frame.url), timestamp: entry.timestamp ?? Date.now(),
      historical: Number.isFinite(entry.timestamp) && entry.timestamp < startedAt });
    if (entries.length > 2000) { entries.shift(); dropped += 1; }
  };
  const rememberTree = (sessionId, node) => {
    if (!node) return;
    const record = { kind: frameKind(node.frame.url ?? '', node.frame.name ?? ''), url: node.frame.url ?? '', name: node.frame.name ?? '' };
    frames.set(node.frame.id, record);
    frames.set(`${sessionId}:${node.frame.id}`, record);
    for (const child of node.childFrames ?? []) rememberTree(sessionId, child);
  };
  const enable = async (sessionId, targetInfo = {}) => {
    sessions.add(sessionId);
    try {
      const worker = ['worker', 'shared_worker', 'service_worker'].includes(targetInfo.type);
      if (worker) frames.set(`${sessionId}:undefined`, { kind: targetInfo.type, url: targetInfo.url || '' });
      else {
        const tree = await client.call('Page.getFrameTree', {}, sessionId);
        rememberTree(sessionId, tree?.frameTree);
      }
      for (const method of worker ? ['Runtime.enable', 'Network.enable'] : ['Runtime.enable', 'Log.enable', 'Network.enable', 'Page.enable']) {
        await client.call(method, {}, sessionId);
      }
      await client.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
    } finally {
      await client.call('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(error => {
        observationErrors.push(error.message);
      });
    }
  };
  const onEvent = event => {
    const params = event.params ?? {};
    if (event.method === 'Target.attachedToTarget' && sessions.has(event.sessionId)) {
      const info = params.targetInfo;
      frames.set(info.targetId, { kind: frameKind(info.url, ''), url: info.url, name: '' });
      enable(params.sessionId, info).catch(error => observationErrors.push(error.message));
      return;
    }
    if (!sessions.has(event.sessionId)) return;
    if (event.method === 'Runtime.executionContextCreated') {
      contexts.set(`${event.sessionId}:${params.context.id}`, params.context.auxData?.frameId);
    } else if (event.method === 'Runtime.executionContextDestroyed') {
      contexts.delete(`${event.sessionId}:${params.executionContextId}`);
    } else if (event.method === 'Page.frameNavigated') {
      rememberTree(event.sessionId, { frame: params.frame });
    } else if (event.method === 'Runtime.consoleAPICalled') {
      const frame = frameOf(event.sessionId, contexts.get(`${event.sessionId}:${params.executionContextId}`));
      const text = params.args.map(remoteText).join(' ');
      // pc-sdk reports card runtime errors only through the forwarded preview console; the host echoes each
      // forwarded record, so lift it out with its own level, source URL and full stack.
      const forwarded = parseRelayLine(text);
      if (forwarded) {
        const formatted = formatEntry(forwarded);
        const errorArg = (forwarded.args ?? []).find(arg => arg && typeof arg === 'object' && arg.type === 'error');
        // Previews are clipped to ~1000 chars, so prefer the structured value; fall back to the clipped preview.
        const serialized = errorArg?.value && typeof errorArg.value === 'object' ? errorArg.value : {};
        let name = serialized.name ?? '';
        let message = serialized.message ?? '';
        let stack = typeof serialized.stack === 'string' ? serialized.stack : '';
        if (!stack && typeof errorArg?.preview === 'string') {
          const field = key => (errorArg.preview.match(new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)`, 'u')) ?? [])[1];
          const unescape = value => (value ?? '').replace(/\\n/gu, '\n').replace(/\\"/gu, '"').replace(/\\\\/gu, '\\');
          name ||= unescape(field('name'));
          message ||= unescape(field('message'));
          stack = unescape(field('stack'));
        }
        add({ kind: 'preview-console', level: formatted.level,
          text: errorArg && (name || message) ? `${name || 'Error'}: ${message}` : formatted.text.split('\n')[0],
          stack: stack ? stack.split('\n').slice(1, 13).map(line => line.trim()).filter(Boolean).join('\n') : '',
          url: summarizeDocumentUrl(forwarded.url ?? ''), timestamp: forwarded.timestamp || params.timestamp },
        { kind: forwarded.appType === 'opencard' ? 'render' : 'service', url: forwarded.url ?? '' });
        return;
      }
      add({ kind: 'console', level: params.type === 'warning' ? 'warn' : params.type, text,
        stack: params.type === 'error' || params.type === 'trace' ? formatStack(params.stackTrace) : '', timestamp: params.timestamp }, frame);
    } else if (event.method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails;
      const frame = frameOf(event.sessionId, contexts.get(`${event.sessionId}:${details.executionContextId}`));
      add({ kind: 'exception', level: 'error', text: (details.exception?.description ?? details.text ?? '').split('\n')[0],
        stack: formatStack(details.stackTrace) || (details.exception?.description ?? '').split('\n').slice(1, 12).join('\n'),
        url: summarizeDocumentUrl(details.url ?? ''), line: details.lineNumber + 1, timestamp: params.timestamp }, frame);
    } else if (event.method === 'Log.entryAdded') {
      const entry = params.entry;
      if (entry.level === 'verbose' || entry.level === 'info') return;
      add({ kind: 'log', level: entry.level === 'warning' ? 'warn' : entry.level, text: `[${entry.source}] ${entry.text}`,
        url: summarizeDocumentUrl(entry.url ?? ''), timestamp: entry.timestamp }, frameOf(event.sessionId, ''));
    } else if (event.method === 'Network.requestWillBeSent') {
      requests.set(`${event.sessionId}:${params.requestId}`, { url: params.request.url, frameId: params.frameId, type: params.type });
      if (requests.size > 2000) requests.delete(requests.keys().next().value);
    } else if (event.method === 'Network.responseReceived' && params.response.status >= 400) {
      const request = requests.get(`${event.sessionId}:${params.requestId}`);
      add({ kind: 'network', level: 'error', text: `${params.response.status} ${summarizeDocumentUrl(params.response.url)}`,
        url: params.type }, frameOf(event.sessionId, request?.frameId));
    } else if (event.method === 'Network.loadingFailed' && !params.canceled) {
      const request = requests.get(`${event.sessionId}:${params.requestId}`);
      add({ kind: 'network', level: 'error', text: `${params.errorText} ${summarizeDocumentUrl(request?.url ?? '')}`,
        url: params.type }, frameOf(event.sessionId, request?.frameId));
    }
    if (event.method === 'Network.loadingFinished' || event.method === 'Network.loadingFailed') {
      requests.delete(`${event.sessionId}:${params.requestId}`);
    }
  };
  try {
    client = await connectCdpClient(cdpUrl, onEvent, { timeoutMs: Math.min(120000, durationMs + 30000), browserSession });
    const { sessionId, target } = await attachPage(client, expectedUrl, pageTargetId);
    await enable(sessionId);
    // Runtime.enable replays the old document's console; with a reload only the new document's output counts.
    const reloadStartedAt = Date.now();
    if (reload) {
      if (reloadFeed) await reloadFeed(client.url);
      else await client.call('Page.reload', {}, sessionId);
    }
    await new Promise(resolve => setTimeout(resolve, durationMs));
    await client.call('Target.getTargets');
    for (const id of sessions) if (id !== sessionId) await client.call('Target.detachFromTarget', { sessionId: id }).catch(() => {});
    await client.call('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
    const replayed = reload ? entries.filter(entry => entry.timestamp < reloadStartedAt - 50).length : 0;
    const sorted = entries.filter(entry => !reload || entry.timestamp >= reloadStartedAt - 50)
      .sort((left, right) => left.timestamp - right.timestamp);
    const uniqueFrames = [...new Map([...frames.values()].map(frame => [`${frame.kind}:${frame.url}`, frame])).values()]
      .map(frame => ({ kind: frame.kind, url: summarizeDocumentUrl(frame.url), ...(frame.name ? { name: frame.name } : {}) }));
    return { ok: observationErrors.length === 0, observationErrors, dropped,
      pageTargetId: target.targetId, pageUrl: summarizePageUrl(target.url),
      durationMs, reloaded: reload, ...(replayed ? { droppedBeforeReload: replayed } : {}),
      coverage: { startedAt: new Date(startedAt).toISOString(), endedAt: new Date().toISOString(), includesRetainedLogs: !reload },
      counts: Object.fromEntries(['preview-console', 'console', 'exception', 'log', 'network'].map(kind => [kind, sorted.filter(entry => entry.kind === kind).length])),
      entries: sorted.slice(-limit), entriesTruncated: sorted.length > limit, frames: uniqueFrames, ...addressReceipt(client) };
  } finally {
    client?.close();
  }
};
