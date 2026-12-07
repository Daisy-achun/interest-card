import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { BROWSER_RESTARTED_HINT, addressReceipt, attachPage, connectCdpClient, isCdpConnectionError, samePreviewPage } from './cdp-client.mjs';
import { inspectPreviewState, matchesExpectedTarget } from './inspect-preview-state.mjs';
import { collectorExpression } from './preview-console-collector.mjs';
import { readJsonInput, readSessionFile, writeSessionFile } from './cli-input.mjs';
import { buildPreviewMessage } from './feed-message.mjs';

export const buildLandingUrl = (previewUrl, pageIndex = '') => {
  if (typeof pageIndex !== 'string' || (pageIndex && !/^pages\/[^#]+$/u.test(pageIndex))) {
    throw new Error('PageIndex must be a registered pages/... route including its business query');
  }
  let url = new URL(previewUrl);
  if (url.pathname.replace(/\/$/u, '') === '/ability/feed-card/preview') {
    const conversationId = resolveFeedConversationId(url.href);
    const host = conversationId.endsWith('_ext') ? 'code.aihub.douyin.com' : 'douyin-ai-coding.bytedance.net';
    url = new URL(`https://${host}/api/apps/open_ai_coding_chat_server/aio_fe/${conversationId}/preview/`);
  } else if (!/^https?:$/u.test(url.protocol) || !/\/preview\/?$/u.test(url.pathname)) {
    throw new Error('Expected a complete miniapp /preview/ URL or a Feed preview URL; a bare domain is not an entry');
  }
  url.searchParams.delete('path');
  if (pageIndex) url.searchParams.set('entry', pageIndex);
  return url.href;
};

export const resolveFeedConversationId = (expectedUrl, fallback = '') => {
  const conversationId = new URL(expectedUrl).searchParams.get('cid') || fallback;
  if (!/^conv_[A-Za-z0-9-]+(?:_ext)?$/u.test(conversationId)) {
    throw new Error('Feed preview URL must identify its runtime cid');
  }
  return conversationId;
};

export const readinessMatches = (inspection, { textPresent = [], textAbsent = [], allowError = false } = {}) => {
  const text = (inspection.documents ?? []).map(document => document.text).join('\n');
  return (inspection.state === 'ready' || (allowError && inspection.state === 'error')) &&
    textPresent.every(value => text.includes(value)) &&
    textAbsent.every(value => !text.includes(value));
};

export const normalizePageRoute = value => {
  const route = String(value ?? '').split(/[?#]/u)[0];
  return /^pages\/[^/]+(?:\/[^/]+)*$/u.test(route) ? route : '';
};

export const getRenderedRoute = inspection => {
  const routes = (inspection.documents ?? []).map(document => {
    for (const value of [document.documentUrl, document.frameElementUrl]) {
      try {
        const url = new URL(String(value).replace(/^blob:/u, ''));
        const route = normalizePageRoute(new URLSearchParams(url.hash.slice(1)).get('path'));
        if (route) return route;
      } catch {}
    }
    return '';
  }).filter(Boolean);
  return [...new Set(routes)].at(-1) ?? '';
};

export const getExpectedRoute = (expectedUrl, configuredRoute = '') => {
  const explicit = normalizePageRoute(configuredRoute);
  if (configuredRoute && !explicit) throw new Error('expectedRoute must be a registered pages/... route');
  if (explicit) return explicit;
  try {
    return normalizePageRoute(new URL(expectedUrl).searchParams.get('entry'));
  } catch {
    return '';
  }
};

export const extractObservedValues = (documents, fields) => {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length) {
    throw new Error('observation fields must be a non-empty object of visible-text patterns');
  }
  const values = {};
  const matches = {};
  for (const [name, field] of Object.entries(fields)) {
    if (!field || typeof field.pattern !== 'string' || !field.pattern.trim() ||
        !['text', 'number'].includes(field.type ?? 'text')) {
      throw new Error(`observation field ${name} requires a pattern and text or number type`);
    }
    const group = field.group ?? 1;
    if (!Number.isInteger(group) || group < 1) throw new Error(`observation field ${name} requires a positive capture group`);
    let pattern;
    try {
      pattern = new RegExp(field.pattern, 'gu');
    } catch {
      throw new Error(`observation field ${name} has an invalid regular expression; use a fields JSON file`);
    }
    const candidates = documents.flatMap(document =>
      [...String(document.text ?? '').matchAll(pattern)]
        .map(match => ({ text: match[0], value: match[group], frameId: document.frameId })),
    );
    if (candidates.length !== 1 || candidates[0].value === undefined) {
      const error = new Error(`observation field ${name} requires exactly one visible match with capture group ${group}; found ${candidates.length}; inspect diagnostics.visibleText and correct the pattern once`);
      error.diagnostics = {
        field: name, pattern: field.pattern, group, matchCount: candidates.length,
        visibleText: documents.slice(0, 3).map(document => ({
          frameId: document.frameId, text: String(document.text ?? '').slice(0, 500),
        })),
      };
      throw error;
    }
    const candidate = candidates[0];
    const value = field.type === 'number' ? Number(candidate.value) : candidate.value.trim();
    if (value === '' || (field.type === 'number' && !Number.isFinite(value))) {
      throw new Error(`observation field ${name} produced an empty or invalid value`);
    }
    values[name] = value;
    matches[name] = candidate;
  }
  return { values, matches };
};

export const observePreview = async (cdpUrl, expectedUrl, scope, output, fields, binding = {}) => {
  if (typeof output !== 'string' || !path.isAbsolute(output)) throw new Error('observation output must be an absolute path');
  if (fs.existsSync(output)) throw new Error('observation output already exists; preserve the original observation');
  const inspection = await inspectPreviewState(cdpUrl, expectedUrl, scope, { ...binding, withText: true });
  if (inspection.diagnostics?.documentSelection?.reason === 'ambiguous-target-document') {
    throw new Error('ambiguous-target-document; observe only after binding a unique visible business document');
  }
  if (inspection.inspectionErrors?.length || !inspection.documents?.length ||
      inspection.documents.some(document => document.textTruncated)) {
    throw new Error('observation requires complete visible business documents without inspection errors');
  }
  const { values, matches } = extractObservedValues(inspection.documents, fields);
  const receipt = { schemaVersion: 1, observedAt: new Date().toISOString(), scope, expectedUrl,
    state: inspection.state, fields, values, matches, documents: inspection.documents };
  const content = `${JSON.stringify(receipt, null, 2)}\n`;
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, content, { flag: 'wx', mode: 0o600 });
  return { ok: true, values, observedAt: receipt.observedAt,
    evidence: { path: output, sha256: createHash('sha256').update(content).digest('hex') } };
};

export const reconcileOperation = async (sessionFile, options) => {
  const session = readSessionFile(sessionFile);
  if (session.lastOperation?.outcome !== 'unknown') throw new Error('No unknown write to reconcile');
  if (!['applied', 'not-applied'].includes(options.conclusion) ||
      typeof options.evidence !== 'string' || !path.isAbsolute(options.evidence)) {
    throw new Error('reconcile requires absolute observation evidence and conclusion applied or not-applied');
  }
  const evidence = readJsonInput(options.evidence, 'observation evidence');
  const urls = [session.previewUrl, session.landingPreviewUrl].filter(Boolean);
  const observedAt = Date.parse(evidence.observedAt);
  if (evidence.schemaVersion !== 1 || !['interest-card', 'landing-page'].includes(evidence.scope) ||
      !urls.some(url => samePreviewPage(evidence.expectedUrl, url)) ||
      !Number.isFinite(observedAt) || !Number.isFinite(Date.parse(session.lastOperation.startedAt)) ||
      observedAt < Date.parse(session.lastOperation.startedAt) || observedAt > Date.now() ||
      !evidence.documents?.length || evidence.documents.some(document => document.pageTargetId !== session.ownedTabId)) {
    throw new Error('Evidence must be a fresh observation of this owned preview after the interrupted write');
  }
  if (!evidence.values || typeof evidence.values !== 'object' || Array.isArray(evidence.values)) {
    throw new Error('Observation evidence must include the actual visible values');
  }
  const inspection = await inspectPreviewState(session.cdpUrl, evidence.expectedUrl, evidence.scope, {
    browserSession: session, pageTargetId: session.ownedTabId, withText: true,
  });
  if (inspection.state !== 'ready' || inspection.inspectionErrors?.length || !inspection.documents?.length ||
      inspection.documents.some(document => document.textTruncated)) {
    throw new Error('Current preview is not readable; retain the unknown write');
  }
  const { values } = extractObservedValues(inspection.documents, evidence.fields);
  if (JSON.stringify(values) !== JSON.stringify(evidence.values)) {
    throw new Error('Visible values changed since observation; record fresh evidence before reconciliation');
  }
  const operation = { ...session.lastOperation, outcome: 'reconciled', conclusion: options.conclusion,
    evidence: options.evidence, reconciledAt: new Date().toISOString() };
  writeSessionFile(sessionFile, { ...session, lastOperation: operation });
  return { ok: true, operation, replayed: false };
};

export const waitForPreview = async (cdpUrl, expectedUrl, scope, {
  textPresent = [], textAbsent = [], stablePasses = 2, timeoutMs = 30000, allowError = false,
  expectedRoute: configuredRoute = '',
  frameId = '', pageTargetId = '', browserSession,
} = {}) => {
  if (!Number.isInteger(stablePasses) || stablePasses < 1 || stablePasses > 20) throw new Error('stablePasses must be an integer from 1 to 20');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error('timeoutMs must be an integer from 1 to 120000');
  if (![textPresent, textAbsent].every(values => Array.isArray(values) && values.every(value => typeof value === 'string' && value.trim()))) {
    throw new Error('textPresent/textAbsent must be arrays of non-empty strings');
  }
  if (textPresent.some(value => textAbsent.includes(value))) throw new Error('readiness text cannot be both present and absent');
  const expectedRoute = scope === 'landing-page' ? getExpectedRoute(expectedUrl, configuredRoute) : '';
  const deadline = Date.now() + timeoutMs;
  let passes = 0;
  let previous = '';
  let inspection;
  let renderedRoute = '';
  let currentCdpUrl = cdpUrl;
  let address = {};
  const readinessDiagnostics = () => {
    const text = (inspection?.documents ?? []).map(document => document.text || '').join('\n');
    return {
      ...address,
      renderedRoute,
      expectedRoute,
      missingText: textPresent.filter(value => !text.includes(value)),
      unexpectedText: textAbsent.filter(value => text.includes(value)),
      lastObservation: inspection ? {
        state: inspection.state,
        renderedRoute,
        documents: (inspection.documents ?? []).map(document => ({
          frameId: document.frameId,
          loaderId: document.loaderId,
          text: String(document.text || '').slice(0, 600),
        })),
      } : undefined,
    };
  };
  const notReady = cutShort => Object.assign(new Error(
    `Preview wait timed out: state=${inspection?.state}, documents=${inspection?.documents?.length}, ` +
    `renderedRoute=${renderedRoute || '<none>'}, expectedRoute=${expectedRoute || '<any>'}; ` +
    `expected text ${JSON.stringify(textPresent)}` +
    (cutShort ? '; the browser responded during this wait, the readiness deadline ended the last inspection' : '') +
    (inspection?.diagnostics?.hostNeedsData ? '; Feed host needs preview data; use inject with --reload once, then retain blocked without attributing a platform outage from local HTTP 200 alone' : '') +
    (expectedRoute && renderedRoute && renderedRoute !== expectedRoute
      ? '; if already navigated in-app, pass the current expectedRoute; if direct entry was ignored, use the real home-page control and record via-home'
      : ''),
  ), { code: 'PREVIEW_WAIT_TIMEOUT', diagnostics: readinessDiagnostics() });
  while (Date.now() < deadline) {
    try {
      inspection = await inspectPreviewState(currentCdpUrl, expectedUrl, scope, {
        withText: true, timeoutMs: Math.max(1, deadline - Date.now()),
        expectedRoute, frameId, pageTargetId, browserSession,
      });
    } catch (error) {
      // Only a deadline that cut an inspection short is a readiness timeout; a full RPC stall stays a CDP fault.
      if (inspection && error.budgetExhausted) throw notReady(true);
      throw error;
    }
    if (inspection.addressChanged) {
      currentCdpUrl = inspection.cdpUrl;
      address = { addressChanged: true, cdpUrl: inspection.cdpUrl, previousCdpUrl: inspection.previousCdpUrl };
    }
    if (inspection.pageTargets?.length === 0) {
      throw new Error(address.addressChanged ? BROWSER_RESTARTED_HINT
        : `Target preview page is not open; open the full expected URL in this session before wait/capture; open pages: ${inspection.openPages || 'none'}`);
    }
    if (inspection.diagnostics?.blockingReason) {
      throw new Error(inspection.diagnostics.blockingReason);
    }
    if (inspection.diagnostics?.documentSelection?.reason === 'ambiguous-target-document') {
      throw new Error('ambiguous-target-document; bind the visible business page with expectedRoute/frameId/pageTargetId');
    }
    renderedRoute = scope === 'landing-page' ? getRenderedRoute(inspection) : '';
    const signature = JSON.stringify(inspection.documents.map(document => ({
      pageTargetId: document.pageTargetId,
      targetId: document.targetId,
      frameId: document.frameId,
      loaderId: document.loaderId,
      documentUrl: document.documentUrl,
      frameElementUrl: document.frameElementUrl,
      renderedRoute: document.renderedRoute,
    })));
    const routeMatches = !expectedRoute || renderedRoute === expectedRoute;
    if (readinessMatches(inspection, { textPresent, textAbsent, allowError }) && routeMatches) {
      passes = signature === previous ? passes + 1 : 1;
      if (passes >= stablePasses) {
        return { ok: true, stablePasses: passes, expectedRoute, renderedRoute, ...inspection, ...address };
      }
    } else passes = 0;
    previous = signature;
    await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(300, deadline - Date.now()))));
  }
  throw notReady(false);
};

export const injectFeed = async (cdpUrl, expectedUrl, feedFile, conversationId, {
  reload = false, pageTargetId = '', browserSession, timeoutMs = 15000,
} = {}) => {
  const runtimeConversationId = resolveFeedConversationId(expectedUrl, conversationId);
  const message = buildPreviewMessage(JSON.parse(fs.readFileSync(feedFile, 'utf8')), runtimeConversationId);
  let client;
  let posts = 0;
  const retryContext = error => {
    if (isCdpConnectionError(error) ||
        !/Execution context was destroyed|Cannot find context|Inspected target navigated or closed/iu.test(error.message)) {
      throw error;
    }
    return null;
  };
  try {
    client = await connectCdpClient(cdpUrl, undefined, { browserSession, timeoutMs });
    const { sessionId, target } = await attachPage(client, expectedUrl, pageTargetId);
    let previousLoader = '';
    if (reload) {
      const { frameTree } = await client.call('Page.getFrameTree', {}, sessionId);
      previousLoader = frameTree?.frame?.loaderId || '';
      if (!previousLoader) throw new Error('Could not identify the Feed document before reload');
      await client.call('Page.reload', {}, sessionId);
    }
    const deadline = client.deadline;
    while (Date.now() < deadline) {
      if (previousLoader) {
        const current = await client.call('Page.getFrameTree', {}, sessionId).catch(retryContext);
        const loader = current?.frameTree?.frame?.loaderId;
        if (!loader || loader === previousLoader) {
          await new Promise(resolve => setTimeout(resolve, 200));
          continue;
        }
        previousLoader = '';
      }
      const host = await client.call('Runtime.evaluate', {
        expression: '({ complete: document.readyState === "complete", text: document.body?.innerText || "", url: location.href })',
        returnByValue: true,
      }, sessionId).catch(retryContext);
      if (!host?.result?.value?.complete ||
          !matchesExpectedTarget(host.result.value.url, expectedUrl)) {
        await new Promise(resolve => setTimeout(resolve, 200));
        continue;
      }
      if (posts > 0 && !host.result.value.text.includes('模板数据加载中')) {
        return { ok: true, sent: true, posts, runtimeConversationId,
          pageTargetId: target.targetId, url: host.result.value.url, ...addressReceipt(client) };
      }
      const result = await client.call('Runtime.evaluate', {
        // Arm the business log collector first: the card only boots (and logs) after this post.
        expression: `(() => { ${collectorExpression()}; window.postMessage(${JSON.stringify(message)}, location.origin); return true; })()`,
        returnByValue: true,
      }, sessionId).catch(retryContext);
      if (!result) {
        await new Promise(resolve => setTimeout(resolve, 200));
        continue;
      }
      if (result.exceptionDetails || result.result?.value !== true) throw new Error('Feed postMessage failed');
      posts += 1;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(`Feed host did not accept preview data after ${posts} posts; verify the host handshake`);
  } catch (error) {
    if (isCdpConnectionError(error)) {
      error.diagnostics = { ...error.diagnostics, posts, runtimeConversationId };
    }
    throw error;
  } finally {
    client?.close();
  }
};

export const capturePreview = async (cdpUrl, expectedUrl, output, {
  scope = 'interest-card', ...readiness
} = {}) => {
  const inspection = await waitForPreview(cdpUrl, expectedUrl, scope, readiness);
  const client = await connectCdpClient(inspection.cdpUrl || cdpUrl, undefined, { browserSession: readiness.browserSession });
  try {
    const { sessionId, target } = await attachPage(client, expectedUrl, inspection.documents?.[0]?.pageTargetId);
    const evaluated = await client.call('Runtime.evaluate', {
      expression: '(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); return true; })()',
      awaitPromise: true,
    }, sessionId);
    if (evaluated.exceptionDetails) throw new Error('Could not wait for compositor frame');
    const { data } = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
    fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    fs.writeFileSync(output, Buffer.from(data, 'base64'));
    const address = inspection.addressChanged
      ? { addressChanged: true, cdpUrl: inspection.cdpUrl, previousCdpUrl: inspection.previousCdpUrl }
      : addressReceipt(client);
    return { ok: true, output: path.resolve(output), pageTargetId: target.targetId, inspection, ...address };
  } finally {
    client.close();
  }
};
