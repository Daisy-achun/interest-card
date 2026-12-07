import { addressReceipt, attachPage, connectCdpClient, isCdpConnectionError } from './cdp-client.mjs';
import { redactLogLine } from './wait-dev-status.mjs';

const safeHeaders = headers => Object.fromEntries(Object.entries(headers ?? {})
  .filter(([name]) => /^(content-type|location|x-tt-logid|x-request-id|traceparent)$/iu.test(name))
  .map(([name, value]) => [name.toLowerCase(), redactLogLine(String(value)).slice(0, 2000)]));

export const matchesRequestUrl = (url, urlIncludes) => {
  try {
    return url.includes(urlIncludes) || decodeURIComponent(url).includes(urlIncludes);
  } catch {
    return url.includes(urlIncludes);
  }
};

export const observePreviewNetwork = async (cdpUrl, expectedUrl, {
  targetId, durationMs = 15000, urlIncludes = '/api/', onReady = () => {}, onRecord = () => {}, browserSession,
} = {}) => {
  const started = Date.now();
  if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > 120000) {
    throw new Error('durationMs must be an integer from 1 to 120000');
  }
  if (typeof urlIncludes !== 'string' || !urlIncludes.trim()) {
    throw new Error('urlIncludes must be a non-empty string, not an array');
  }
  const sessions = new Set();
  const requests = new Map();
  const pendingBodies = new Set();
  const records = [];
  const observationErrors = [];
  let connectionError;
  let stop;
  let observing = true;
  let armedAt;
  const recordConnectionError = error => {
    if (!observing || connectionError) return;
    connectionError = error;
    observationErrors.push(error.message);
    stop?.();
  };
  let client;
  let address = {};
  const receipt = () => ({
    ok: !connectionError && observationErrors.length === 0 && requests.size === 0,
    complete: !connectionError && observationErrors.length === 0 && requests.size === 0 && !records.some(record => record.bodyError),
    ...(connectionError ? { status: 'blocked', code: connectionError.code, error: connectionError.message } : {}),
    coverage: { startedAt: armedAt ?? null, endedAt: new Date().toISOString(), earlierRequestsAvailable: false,
      urlIncludes, settleDurationMs: durationMs, targets: [...sessions] },
    summary: { matched: records.length + requests.size,
      failed: records.filter(record => record.error || record.status >= 400).length,
      unfinished: requests.size, businessVerified: false },
    ...(!records.length && !requests.size
      ? { note: 'No matching requests observed; start network with an action batch to capture its requests. Earlier requests are unavailable.' } : {}),
    records, unfinished: [...requests.values()], observationErrors, elapsedMs: Date.now() - started, ...address,
  });
  const enable = async sessionId => {
    sessions.add(sessionId);
    try {
      await client.call('Network.enable', {}, sessionId);
      await client.call('Target.setAutoAttach', {
        autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      }, sessionId);
    } finally {
      await client.call('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
    }
  };
  const onEvent = event => {
    if (event.method === 'Target.attachedToTarget' && sessions.has(event.sessionId)) {
      if (['iframe', 'worker', 'shared_worker'].includes(event.params.targetInfo.type)) enable(event.params.sessionId).catch(error => {
        observationErrors.push(error.message);
      });
      else client.call('Runtime.runIfWaitingForDebugger', {}, event.params.sessionId).catch(() => {});
      return;
    }
    if (!sessions.has(event.sessionId)) return;
    const params = event.params ?? {};
    const key = `${event.sessionId}:${params.requestId}`;
    if (event.method === 'Network.requestWillBeSent' &&
        (requests.has(key) || matchesRequestUrl(params.request.url, urlIncludes))) {
      const previous = requests.get(key);
      requests.set(key, {
        requestId: params.requestId, frameId: params.frameId, sessionId: event.sessionId,
        url: redactLogLine(params.request.url), method: params.request.method,
        type: params.type, initiatorType: params.initiator?.type,
        requestHeaders: safeHeaders(params.request.headers),
        ...(typeof params.request.postData === 'string' ? {
          postData: redactLogLine(params.request.postData).slice(0, 4000),
          postDataTruncated: params.request.postData.length > 4000,
        } : {}),
        startedTimestamp: params.timestamp,
        ...(previous && params.redirectResponse ? {
          initialUrl: previous.initialUrl ?? previous.url,
          redirects: [...(previous.redirects ?? []), {
            url: previous.url, method: previous.method, status: params.redirectResponse.status,
            headers: safeHeaders(params.redirectResponse.headers),
          }],
        } : {}),
        observedAt: new Date().toISOString(),
      });
    }
    const record = requests.get(key);
    if (!record) return;
    if (event.method === 'Network.responseReceived') Object.assign(record, {
      status: params.response.status, mimeType: params.response.mimeType,
      responseHeaders: safeHeaders(params.response.headers),
      fromCache: Boolean(params.response.fromDiskCache || params.response.fromPrefetchCache),
      fromServiceWorker: Boolean(params.response.fromServiceWorker),
    });
    if (event.method === 'Network.requestServedFromCache') record.fromCache = true;
    if (['Network.loadingFinished', 'Network.loadingFailed'].includes(event.method) &&
        Number.isFinite(params.timestamp) && Number.isFinite(record.startedTimestamp)) {
      record.durationMs = Math.round((params.timestamp - record.startedTimestamp) * 1000);
    }
    if (event.method === 'Network.loadingFailed') {
      record.error = params.errorText;
      records.push(record);
      onRecord(record);
      requests.delete(key);
    }
    if (event.method === 'Network.loadingFinished') {
      requests.delete(key);
      const bodyPromise = client.call('Network.getResponseBody', { requestId: params.requestId }, event.sessionId)
        .then(body => {
          if (body.base64Encoded && record.mimeType && !/text|json|javascript|xml|svg|urlencoded/iu.test(record.mimeType)) {
            record.bodyOmitted = 'binary';
            record.bodyBytes = Buffer.from(body.body, 'base64').length;
            return;
          }
          const text = body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body;
          record.responseBody = redactLogLine(text).slice(0, 12000);
          record.bodyTruncated = text.length > 12000;
        })
        .catch(error => {
          record.bodyError = error.message;
          if (isCdpConnectionError(error)) recordConnectionError(error);
        })
        .finally(() => {
          records.push(record);
          onRecord(record);
          pendingBodies.delete(bodyPromise);
        });
      pendingBodies.add(bodyPromise);
    }
  };
  try {
    client = await connectCdpClient(cdpUrl, onEvent, { onClose: recordConnectionError, browserSession });
    address = addressReceipt(client);
    const { sessionId, target } = await attachPage(client, expectedUrl, targetId);
    await enable(sessionId);
    armedAt = new Date().toISOString();
    await onReady({ event: 'ready', pageTargetId: target.targetId, durationMs, urlIncludes, ...address });
    await new Promise(resolve => {
      const timer = setTimeout(resolve, durationMs);
      stop = () => { clearTimeout(timer); resolve(); };
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
      if (client.closed) stop();
    });
    await Promise.allSettled(pendingBodies);
    return receipt();
  } catch (error) {
    if (!isCdpConnectionError(error) || error.failedStep) {
      if (armedAt && !client.closed) await new Promise(resolve => setTimeout(resolve, durationMs));
      await Promise.allSettled(pendingBodies);
      error.network = receipt();
      throw error;
    }
    recordConnectionError(error);
    await Promise.allSettled(pendingBodies);
    return receipt();
  } finally {
    observing = false;
    if (stop) {
      process.removeListener('SIGTERM', stop);
      process.removeListener('SIGINT', stop);
    }
    for (const sessionId of sessions) {
      await client.call('Target.setAutoAttach', {
        autoAttach: false, waitForDebuggerOnStart: false, flatten: true,
      }, sessionId).catch(() => {});
      await client.call('Network.disable', {}, sessionId).catch(() => {});
      await client.call('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
    client?.close();
  }
};
