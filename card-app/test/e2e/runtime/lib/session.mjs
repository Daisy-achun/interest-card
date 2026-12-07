import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { attachPage, connectCdpClient, samePreviewPage } from './cdp-client.mjs';
import { readSessionFile, writeSessionFile } from './cli-input.mjs';
import { buildLandingUrl, injectFeed } from './preview-session.mjs';
import { collectorExpression } from './preview-console-collector.mjs';
import { resolveCardAppRoot, waitDevStatus } from './wait-dev-status.mjs';
import { probeBrowserHealth } from './probe-browser-health.mjs';
import { ensureWebgl } from './ensure-webgl.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });

export const withPreviewScene = (previewUrl, previewScene = 'feed') => {
  if (!['feed', 'post'].includes(previewScene)) throw fail('INVALID_ARGUMENTS', 'Preview scene must be feed or post');
  const url = new URL(previewUrl);
  url.searchParams.delete('preview_scene');
  if (previewScene === 'post') url.searchParams.set('preview_scene', 'post');
  return url.href;
};

export const boundPage = async (session, timeoutMs, callback) => {
  const client = await connectCdpClient(session.cdpUrl, undefined, { browserSession: session, timeoutMs });
  try {
    const { targetInfos } = await client.call('Target.getTargets');
    const target = targetInfos.find(item => item.type === 'page' && item.targetId === session.ownedTabId);
    if (!target) throw fail('SESSION_STALE', 'Owned tab missing; open a new --session without replaying writes');
    const { sessionId } = await attachPage(client, target.url, target.targetId);
    return await callback(client, sessionId, target);
  } finally {
    client.close();
  }
};

export const preflightCardData = async (feed, status, timeoutMs, request = fetch) => {
  if (String(feed.DataFetchMode ?? feed.dataFetchMode ?? '').toLowerCase() !== 'dynamic') return;
  const port = status.serverPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw fail('CARD_DATA_UNAVAILABLE', 'Invalid local server port');
  const response = await request(`http://127.0.0.1:${port}/api/dy_card/data`, {
    signal: AbortSignal.timeout(Math.min(10000, timeoutMs)), redirect: 'error',
  });
  let value;
  try {
    const body = await response.json();
    value = body.success === true && typeof body.data === 'string' ? JSON.parse(body.data) : null;
  } catch {}
  if (response.status !== 200 || !value || typeof value !== 'object' || Array.isArray(value)) {
    throw fail('CARD_DATA_UNAVAILABLE', `Local card data unavailable: HTTP ${response.status}; expected success=true and JSON-string object data`);
  }
};

export const prepareProject = async (options, deps = {}) => {
  const root = resolveCardAppRoot(options.projectRoot);
  const feedFile = path.join(root, 'feed/feed-card.json');
  if (!fs.existsSync(feedFile)) throw fail('PROJECT_NOT_FOUND', 'Run in card-app with feed/feed-card.json or pass --project-root');
  const feed = JSON.parse(fs.readFileSync(feedFile, 'utf8'));
  const ready = await (deps.waitDevStatus || waitDevStatus)({ projectRoot: root, timeoutMs: options.timeoutMs });
  const conversationId = ready.runtimeConversationId;
  if (!/^conv_[A-Za-z0-9-]+(?:_ext)?$/u.test(conversationId || '')) {
    throw fail('RUNTIME_CID_MISSING', 'Cannot identify one runtime CID from dev/status or sandbox metadata');
  }
  await preflightCardData(feed, ready.status, options.timeoutMs, deps.fetch);
  const host = conversationId.endsWith('_ext') ? 'aihub.douyin.com' : 'open-admin.bytedance.net';
  const previewScene = options.previewScene || 'feed';
  const previewUrl = withPreviewScene(
    `https://${host}/ability/feed-card/preview?cid=${conversationId}&need_cal_color=1&scale=1&show_qr_code=0`,
    previewScene,
  );
  const routes = [...new Set((feed.ContentInfoList || []).map(item => item.PageIndex).filter(Boolean))];
  const route = feed.PageIndex ?? feed.pageIndex ?? feed.Path ?? (routes.length === 1 ? routes[0] : '');
  return { projectRoot: root, feedFile, conversationId, runtimeConversationId: conversationId,
    previewScene, previewUrl, landingPreviewUrl: buildLandingUrl(previewUrl, route) };
};

export const navigatePreview = async (session, options, client, sessionId) => {
  const destination = options.inputs[0] === 'landing' ? session.landingPreviewUrl : session.previewUrl;
  session.lastOperation = { id: randomUUID(), op: 'open', outcome: 'unknown', startedAt: new Date().toISOString() };
  writeSessionFile(options.sessionFile, session);
  await client.call('Page.enable', {}, sessionId);
  await client.call('Page.addScriptToEvaluateOnNewDocument', { source: collectorExpression() }, sessionId);
  const result = await client.call('Page.navigate', { url: destination }, sessionId);
  if (result.errorText) throw fail('NAVIGATION_FAILED', result.errorText);
  while (true) {
    const { targetInfos } = await client.call('Target.getTargets');
    if (targetInfos.some(target => target.targetId === session.ownedTabId && samePreviewPage(target.url, destination))) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (options.inputs[0] !== 'landing') {
    await injectFeed(session.cdpUrl, destination, session.feedFile, session.runtimeConversationId, {
      pageTargetId: session.ownedTabId, browserSession: session, timeoutMs: options.timeoutMs,
    });
  }
  session.lastOperation.outcome = 'confirmed';
  writeSessionFile(options.sessionFile, session);
};

export const openPreview = async (options, deps = {}) => {
  fs.mkdirSync(path.dirname(options.sessionFile), { recursive: true, mode: 0o700 });
  let previousRefs;
  if (fs.existsSync(options.sessionFile)) {
    const session = readSessionFile(options.sessionFile, { allowClosed: true });
    previousRefs = session.pcsdkRefs || session.pcsdkSnapshot;
    if (session.sessionOpen) {
      if (session.lastOperation?.outcome === 'unknown') throw fail('ACTION_RESULT_UNKNOWN', 'Snapshot and reconcile before navigation');
      await boundPage(session, options.timeoutMs, async (client, sessionId, target) => {
        const previewScene = options.previewSceneExplicit
          ? options.previewScene
          : session.previewScene || (new URL(session.previewUrl).searchParams.get('preview_scene') === 'post' ? 'post' : 'feed');
        const previewUrl = withPreviewScene(session.previewUrl, previewScene);
        if (session.previewScene !== previewScene || session.previewUrl !== previewUrl) {
          Object.assign(session, { previewScene, previewUrl });
          writeSessionFile(options.sessionFile, session);
        }
        const destination = options.inputs[0] === 'landing' ? session.landingPreviewUrl : session.previewUrl;
        if (!samePreviewPage(target.url, destination)) await navigatePreview(session, options, client, sessionId);
      });
      return session;
    }
  }
  const project = await (deps.prepareProject || prepareProject)(options);
  const webgl = await (deps.ensureWebgl || ensureWebgl)({
    projectRoot: project.projectRoot, action: 'enable', ifIdle: true,
    timeoutMs: Math.min(30000, options.timeoutMs),
  });
  if (!webgl.ok) throw fail(webgl.code || 'WEBGL_UNAVAILABLE', 'WebGL unavailable; automatic enablement did not complete, do not accept a blank canvas');
  const health = await (deps.probeBrowserHealth || probeBrowserHealth)({ timeoutMs: Math.min(8000, options.timeoutMs) });
  if (!health.ok) throw fail(health.code, health.error);
  const client = await connectCdpClient(health.cdpUrl, undefined, { timeoutMs: options.timeoutMs });
  let session;
  try {
    const { targetId } = await client.call('Target.createTarget', { url: 'about:blank', background: false });
    session = { ...project, schemaVersion: 1, kind: 'feed-preview-session', ok: true, sessionOpen: true,
      cdpUrl: client.url, ownedTabId: targetId, viewport: { width: 375, height: 812 },
      ...(previousRefs ? { pcsdkRefs: previousRefs } : {}) };
    writeSessionFile(options.sessionFile, session);
    const { sessionId } = await attachPage(client, 'about:blank', targetId);
    await client.call('Emulation.setDeviceMetricsOverride', { ...session.viewport, deviceScaleFactor: 1, mobile: false }, sessionId);
    await navigatePreview(session, options, client, sessionId);
    return session;
  } catch (error) {
    if (session?.ownedTabId) {
      try {
        const { success } = await client.call('Target.closeTarget', { targetId: session.ownedTabId });
        if (success) writeSessionFile(options.sessionFile, { ...session, sessionOpen: false });
      } catch {}
    }
    throw error;
  } finally {
    client.close();
  }
};

export const closeSession = async (session, timeoutMs = 10000) => {
  if (session.sessionOpen === false) return { ok: true, closed: true, alreadyClosed: true };
  if (!session.ownedTabId) throw fail('SESSION_UNBOUND', 'Refusing to close a tab without ownership');
  return boundPage(session, timeoutMs, async client => {
    const { success } = await client.call('Target.closeTarget', { targetId: session.ownedTabId });
    if (!success) throw fail('CLOSE_FAILED', 'Owned tab did not close');
    return { ok: true, closed: true };
  });
};

export const doctor = async options => {
  const health = await probeBrowserHealth({ diagnostics: true, timeoutMs: Math.min(8000, options.timeoutMs) });
  if (!health.ok) return { ...health, engine: 'cdp', node: process.versions.node };
  const webgl = await ensureWebgl({ projectRoot: resolveCardAppRoot(options.projectRoot),
    action: 'enable', ifIdle: true,
    timeoutMs: Math.min(60000, options.timeoutMs) });
  return { ok: webgl.ok, engine: 'cdp', node: process.versions.node, browser: health.status, webgl,
    businessVerified: false };
};
