import fs from 'node:fs';
import { BROWSER_RESTARTED_HINT, addressReceipt, connectCdpClient, describeOpenPages, isCdpConnectionError, matchesExpectedTarget, validateCdpUrl } from './cdp-client.mjs';
import { readJsonInput } from './cli-input.mjs';
import { collectDocumentIdentity, getDocumentRoute, selectPreviewDocuments } from './preview-document.mjs';
import { readPcSdkControls } from './pcsdk-dom.mjs';

export { matchesExpectedTarget } from './cdp-client.mjs';

const LOADING_PATTERNS = [
  /模板数据加载中/u,
  /正在加载[^。！？\n]{0,24}/u,
  /加载中(?:…+|\.{1,3}|～|~)?/u,
  /\bloading(?:…+|\.{1,3})?\b/iu,
];

const ERROR_PATTERNS = [
  /加载失败/u,
  /请求失败/u,
  /网络(?:连接)?异常/u,
  /发生错误/u,
  /出错(?:了)?/u,
  /\b(?:500|502|503|504)\s+(?:bad gateway|internal server error|service unavailable|gateway timeout)\b/iu,
  /\bfailed to load\b/iu,
];

const LANDING_URL = /^blob:https?:.*#path=/u;
const FEED_HOST_URL = /\/ability\/feed-card\/preview(?:[/?#]|$)/u;

const normalizeLine = value => String(value ?? '').replace(/\s+/gu, ' ').trim();

export const summarizeDocumentUrl = value => {
  const raw = String(value ?? '');
  if (!raw.startsWith('blob:')) return raw.slice(0, 500);
  try {
    const inner = new URL(raw.slice(5));
    const pagePath = new URLSearchParams(inner.hash.slice(1)).get('path');
    return `blob:${inner.origin}${pagePath ? `#path=${pagePath}` : ''}`;
  } catch {
    return raw.slice(0, 500);
  }
};

const findMatch = (documents, patterns) => {
  for (const document of documents) {
    const lines = String(document.text ?? '')
      .split(/\r?\n/u)
      .map(normalizeLine)
      .filter(Boolean);
    for (const line of lines) {
      if (patterns.some(pattern => pattern.test(line))) {
        return {
          text: line.slice(0, 160),
          targetUrl: summarizeDocumentUrl(document.targetUrl),
          documentUrl: summarizeDocumentUrl(document.documentUrl),
        };
      }
    }
  }
  return null;
};

const isWidgetDocument = document =>
  /\/card_preview\//u.test(document.targetUrl ?? '') ||
  /\/card_preview\//u.test(document.frameUrl ?? '') ||
  /\/card_preview\//u.test(document.documentUrl ?? '') ||
  document.documentUrl === 'about:srcdoc' ||
  document.hasWidgetRoot;

const isLandingDocument = document =>
  LANDING_URL.test(document.frameUrl ?? '') ||
  LANDING_URL.test(document.frameElementUrl ?? '') ||
  LANDING_URL.test(document.documentUrl ?? '') ||
  document.hasLandingRoot;

export const selectSurfaceDocuments = (documents, scope, binding = {}) => {
  if (documents.some(document => document.frameVisible !== undefined) ||
      binding.expectedRoute || binding.frameId || binding.pageTargetId) {
    return selectPreviewDocuments(documents, scope, binding).documents;
  }
  if (scope === 'landing-page') {
    const landingDocuments = documents.filter(document =>
      !FEED_HOST_URL.test(document.ownerPageUrl ?? document.targetUrl ?? '') && isLandingDocument(document),
    );
    const contentDocuments = landingDocuments.filter(document => normalizeLine(document.text));
    const currentDocument = contentDocuments.at(-1) ?? landingDocuments.at(-1);
    return currentDocument ? [currentDocument] : [];
  }
  return documents.filter(isWidgetDocument);
};

export const summarizeResourceUrl = value => {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return '<invalid-resource-url>';
  }
};

export const collectPreviewDiagnostics = (documents, scope, state) => {
  const previewRoots = documents.filter(document =>
    /\/(?:card_preview|preview)\/(?:[?#]|$)/u.test(document.documentUrl ?? ''),
  );
  const relevant = documents.filter(document =>
    isWidgetDocument(document) ||
    (isLandingDocument(document) &&
      (scope === 'interest-card' || !FEED_HOST_URL.test(document.ownerPageUrl ?? document.targetUrl ?? ''))) ||
    previewRoots.some(root => root.path && document.path?.startsWith(`${root.path}.`) &&
      (root.pageTargetId ?? root.targetId) === (document.pageTargetId ?? document.targetId)),
  );
  const scriptFailures = relevant.flatMap(document =>
    (document.resourceFailures ?? []).filter(resource =>
      resource.initiatorType === 'script' &&
      resource.status >= 400 &&
      /\/(?:card_preview|preview)\//u.test(resource.url),
    ).map(resource => ({
      frameId: document.frameId,
      documentUrl: summarizeDocumentUrl(document.documentUrl),
      url: summarizeResourceUrl(resource.url),
      status: resource.status,
    })),
  ).slice(-10);
  const hostNeedsData = scope === 'interest-card' && documents.some(document =>
    FEED_HOST_URL.test(document.documentUrl ?? '') && /模板数据加载中/u.test(document.text ?? ''),
  );
  const blockingReason = state === 'unknown' && scriptFailures.length
    ? `Business frame script failed: HTTP ${scriptFailures[0].status} ${scriptFailures[0].url}`
    : '';
  return { hostNeedsData, scriptFailures, blockingReason };
};

export const classifyPreviewDocuments = (documents, inspectionErrors = [], scope = 'interest-card', binding = {}) => {
  const widgetDocuments = documents.filter(isWidgetDocument);
  const landingDocuments = documents.filter(isLandingDocument);
  const surfaceDocuments = selectSurfaceDocuments(documents, scope, binding);
  const selection = selectPreviewDocuments(documents, scope, binding);
  const errorMatch = findMatch(surfaceDocuments, ERROR_PATTERNS);
  const loadingMatch = findMatch(surfaceDocuments, LOADING_PATTERNS);
  const contentDocuments = surfaceDocuments.filter(document => normalizeLine(document.text) || document.hasVisibleCanvas || document.controls?.length);

  const match = errorMatch ?? loadingMatch;
  const state = errorMatch
    ? 'error'
    : loadingMatch
      ? 'loading'
      : contentDocuments.length
        ? 'ready'
        : 'unknown';

  return {
    state,
    match: match?.text ?? '',
    targetUrl: match?.targetUrl ?? '',
    documentUrl: match?.documentUrl ?? '',
    inspectedTargets: new Set(documents.map(document => document.targetId)).size,
    inspectedDocuments: documents.length,
    widgetDocuments: widgetDocuments.length,
    landingDocuments: landingDocuments.length,
    surfaceDocuments: surfaceDocuments.length,
    inspectionErrors,
    diagnostics: {
      ...collectPreviewDiagnostics(documents, scope, state),
      ...(documents.some(document => document.frameVisible !== undefined) || Object.keys(binding).length
        ? { documentSelection: { reason: selection.reason, candidates: selection.candidates } }
        : {}),
    },
  };
};

export const summarizeSurfaceDocuments = (documents, scope, binding = {}) =>
  selectSurfaceDocuments(documents, scope, binding).map(document => ({
    targetId: document.targetId,
    targetType: document.targetType,
    pageTargetId: document.pageTargetId,
    frameId: document.frameId,
    renderedRoute: getDocumentRoute(document),
    frameVisible: document.frameVisible,
    path: document.path,
    targetUrl: summarizeDocumentUrl(document.targetUrl),
    documentUrl: summarizeDocumentUrl(document.documentUrl),
    frameElementUrl: summarizeDocumentUrl(document.frameElementUrl),
    text: String(document.text ?? '').slice(0, 12000),
    textTruncated: String(document.text ?? '').length > 12000,
    ...(document.layout ? { layout: document.layout } : {}),
    ...(document.controls ? { controls: document.controls } : {}),
    ...(document.documentKey ? { documentKey: document.documentKey } : {}),
    ...(document.documentNodeId ? { documentNodeId: document.documentNodeId } : {}),
    ...(document.loaderId ? { loaderId: document.loaderId } : {}),
  }));

export const collectPreviewDocument = ({ selectors = [], identity = {} } = {}) => {
  const roots = [document];
  for (let index = 0; index < roots.length; index += 1) {
    for (const element of roots[index].querySelectorAll('*')) {
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }
  const all = selector => roots.flatMap(root => Array.from(root.querySelectorAll(selector)));
  const isVisible = element => {
    if (!(element instanceof Element)) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        return false;
      }
    }
    return true;
  };
  const lines = [];
  for (const root of roots) {
    const walker = document.createTreeWalker(root === document ? document.body || document.documentElement : root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const text = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (text && isVisible(node.parentElement)) lines.push(text);
    }
  }
  const measure = element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      tag: element.tagName, className: String(element.className ?? '').slice(0, 200),
      node: {
        id: String(element.id ?? '').slice(0, 200),
        width: typeof element.width === 'number' ? element.width : null,
        height: typeof element.height === 'number' ? element.height : null,
        getContextType: typeof element.getContext,
        createImageType: typeof element.createImage,
        toDataURLType: typeof element.toDataURL,
      },
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
      scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
      scrollTop: element.scrollTop, scrollLeft: element.scrollLeft,
      style: Object.fromEntries([
        'display', 'width', 'height', 'minWidth', 'minHeight', 'overflow', 'overflowX', 'overflowY',
        'flexGrow', 'flexShrink', 'flexBasis', 'alignItems', 'justifyContent',
        'fontSize', 'lineHeight', 'whiteSpace', 'backgroundImage',
      ].map(name => [name, name === 'backgroundImage' ? style[name].replace(/url\([^)]*\)/gu, 'url(<resource>)') : style[name]])),
    };
  };
  const layout = selectors.map(selector => {
    try {
      const elements = all(selector);
      return { selector, count: elements.length, elements: elements.slice(0, 5).map(element => {
        const ancestors = [];
        let parent = element.parentElement ?? element.getRootNode().host;
        while (parent && ancestors.length < 3) {
          ancestors.push(measure(parent));
          parent = parent.parentElement ?? parent.getRootNode().host;
        }
        return { ...measure(element), ancestors };
      }) };
    } catch (error) {
      return { selector, error: error.message };
    }
  });
  const scriptResources = new Map();
  for (const resource of performance.getEntriesByType('resource')) {
    if (resource.initiatorType === 'script') scriptResources.set(resource.name, resource);
  }
  const hasVisibleCanvas = all('canvas').some(isVisible);
  return {
    url: window.location.href,
    ...identity,
    frameElementUrl: window.frameElement?.src || '',
    text: lines.join('\n'),
    hasVisibleCanvas,
    hasContent: Boolean(identity.hasContent || hasVisibleCanvas),
    visibleTextNodes: lines.length,
    hasWidgetRoot: all('.widget-root').length > 0,
    hasLandingRoot: all('.taro_page_show,.taro_page').length > 0,
    hasLandingFrame: Array.from(document.querySelectorAll('iframe')).some(frame =>
      /^blob:https?:.*#path=/.test(frame.src || '')
    ),
    resourceFailures: [...scriptResources.values()]
      .filter(resource => resource.responseStatus >= 400)
      .slice(-10).map(resource => ({
        url: resource.name, status: resource.responseStatus, initiatorType: resource.initiatorType,
      })),
    ...(selectors.length ? { layout: { viewport: { width: innerWidth, height: innerHeight }, selectors: layout } } : {}),
  };
};

export const validateLayoutSelectors = selectors => {
  if (!Array.isArray(selectors) || selectors.length > 10 ||
      selectors.some(selector => typeof selector !== 'string' || !selector.trim() || selector.length > 300)) {
    throw new Error('selectors must be an array of at most 10 non-empty CSS selectors, each up to 300 characters');
  }
  return selectors;
};

// Accepts one CSS selector, a JSON file, [{selector}], or {"label": ".selector"}.
export const normalizeLayoutSelectors = input => {
  let value = input;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text.startsWith('[') || text.startsWith('{')) {
      try { value = JSON.parse(text); } catch { throw new Error('--selectors-json is not valid JSON; use a JSON file to avoid shell escaping'); }
    } else if (fs.existsSync(text) && fs.statSync(text).isFile()) {
      value = readJsonInput(text, '--selectors-json');
    } else {
      value = [text];
    }
  }
  const entries = Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : value;
  if (!Array.isArray(entries)) return validateLayoutSelectors(entries);
  return validateLayoutSelectors(entries.flatMap(entry => Array.isArray(entry) ? entry
    : entry && typeof entry === 'object' ? [entry.selector ?? entry.css ?? entry] : [entry]));
};

const flattenFrameTree = (frameTree, path = 'top') => {
  if (!frameTree?.frame) return [];
  const current = [{
    frameId: frameTree.frame.id,
    frameUrl: frameTree.frame.url,
    loaderId: frameTree.frame.loaderId,
    path,
  }];
  const children = (frameTree.childFrames ?? []).flatMap((child, index) =>
    flattenFrameTree(child, `${path}.iframe[${index}]`),
  );
  return [...current, ...children];
};

export const selectChildTargets = (targets, frameIds) =>
  targets.filter(target => target.type === 'iframe' && frameIds.has(target.parentFrameId));

export const inspectPreviewState = async (cdpUrl, expectedTargetUrl = '', scope = 'interest-card', {
  withText = false, withControls = false, selectors = [], timeoutMs = 30000, expectedRoute = '', frameId = '', pageTargetId = '', browserSession,
} = {}) => {
  validateLayoutSelectors(selectors);
  if (!['interest-card', 'landing-page', 'feed-host'].includes(scope)) {
    throw new Error('scope must be interest-card, landing-page or feed-host');
  }
  if (scope === 'landing-page' && FEED_HOST_URL.test(expectedTargetUrl)) {
    throw new Error('Feed contains OpenCard blob frames, not a landing-page target; open landingPreviewUrl after the CTA bridge');
  }
  const documents = [];
  const pageTargets = [];
  const inspectionErrors = [];
  let openPages = '';
  const client = await connectCdpClient(validateCdpUrl(cdpUrl), undefined, { timeoutMs, browserSession });

  try {
    await client.call('Target.setDiscoverTargets', { discover: true });
    const { targetInfos = [] } = await client.call('Target.getTargets');
    pageTargets.push(...targetInfos.filter(target =>
      target.type === 'page' && matchesExpectedTarget(target.url, expectedTargetUrl),
    ).map(target => ({ targetId: target.targetId, url: target.url, type: target.type })));
    if (!pageTargets.length) openPages = describeOpenPages(targetInfos);
    const targets = targetInfos.filter(target =>
      target.type === 'page' && matchesExpectedTarget(target.url, expectedTargetUrl) &&
      (!pageTargetId || target.targetId === pageTargetId),
    );
    const queued = new Set(targets.map(target => target.targetId));
    const owners = new Map(targets.map(target => [target.targetId, target]));

    for (const target of targets) {
      let sessionId;
      try {
        ({ sessionId } = await client.call('Target.attachToTarget', {
          targetId: target.targetId,
          flatten: true,
        }));
        const { frameTree } = await client.call('Page.getFrameTree', {}, sessionId);
        const frames = flattenFrameTree(frameTree);
        const owner = owners.get(target.targetId);
        for (const child of selectChildTargets(targetInfos, new Set(frames.map(frame => frame.frameId)))) {
          if (queued.has(child.targetId)) continue;
          queued.add(child.targetId);
          owners.set(child.targetId, owner);
          targets.push(child);
        }
        for (const frame of frames) {
          try {
            const { executionContextId } = await client.call(
              'Page.createIsolatedWorld',
              {
                frameId: frame.frameId,
                worldName: `interest-card-browser-${frame.frameId}`,
                grantUniveralAccess: false,
              },
              sessionId,
            );
            const result = await client.call(
              'Runtime.evaluate',
              {
                expression: `(${collectPreviewDocument.toString()})({selectors:${JSON.stringify(selectors)},identity:(${collectDocumentIdentity.toString()})()})`,
                contextId: executionContextId,
                returnByValue: true,
                awaitPromise: true,
              },
              sessionId,
            );
            const document = result?.result?.value;
            if (document) {
              if (withControls && document.frameVisible !== false) {
                Object.assign(document, await readPcSdkControls(client, sessionId, executionContextId));
                document.hasContent ||= document.controls.length > 0;
              }
              documents.push({
                targetId: target.targetId,
                pageTargetId: owner.targetId,
                ownerPageUrl: owner.url,
                frameId: frame.frameId,
                loaderId: frame.loaderId,
                targetType: target.type,
                targetUrl: target.url,
                frameUrl: frame.frameUrl,
                frameElementUrl: document.frameElementUrl,
                documentUrl: document.url || frame.frameUrl,
                path: frame.path,
                text: document.text,
                visibleTextNodes: document.visibleTextNodes,
                hasWidgetRoot: document.hasWidgetRoot,
                hasLandingRoot: document.hasLandingRoot,
                hasLandingFrame: document.hasLandingFrame,
                frameVisible: document.frameVisible && (!withControls || document.isActivePage !== false),
                hasContent: document.hasContent,
                hasVisibleCanvas: document.hasVisibleCanvas,
                resourceFailures: document.resourceFailures,
                layout: document.layout,
                controls: document.controls,
                ...(withControls ? { documentKey: document.url, documentNodeId: document.documentNodeId } : {}),
              });
            }
          } catch (error) {
            if (isCdpConnectionError(error)) throw error;
            inspectionErrors.push(
              `${target.type}:${frame.frameUrl || frame.frameId}: ${error.message}`,
            );
          }
        }
      } catch (error) {
        if (isCdpConnectionError(error)) throw error;
        inspectionErrors.push(`${target.type}:${target.url || target.targetId}: ${error.message}`);
      } finally {
        if (sessionId) {
          await client.call('Target.detachFromTarget', { sessionId }).catch(() => {});
        }
      }
    }
  } finally {
    client.close();
  }

  const binding = { expectedRoute, frameId, pageTargetId };
  const result = classifyPreviewDocuments(documents, inspectionErrors, scope, binding);
  result.pageTargets = pageTargets;
  if (openPages) {
    result.openPages = openPages;
    if (client.addressChanged) result.diagnostics.blockingReason = BROWSER_RESTARTED_HINT;
  }
  Object.assign(result, addressReceipt(client));
  if (withText || withControls || selectors.length) result.documents = summarizeSurfaceDocuments(documents, scope, binding);
  if (process.env.DEBUG_PREVIEW_INSPECTION === '1') {
    result.documentSamples = documents.map(document => ({
      targetType: document.targetType,
      targetUrl: summarizeDocumentUrl(document.targetUrl),
      frameUrl: summarizeDocumentUrl(document.frameUrl),
      frameElementUrl: summarizeDocumentUrl(document.frameElementUrl),
      documentUrl: summarizeDocumentUrl(document.documentUrl),
      path: document.path,
      text: normalizeLine(document.text).slice(0, 300),
      visibleTextNodes: document.visibleTextNodes,
      hasWidgetRoot: document.hasWidgetRoot,
      hasLandingRoot: document.hasLandingRoot,
      hasLandingFrame: document.hasLandingFrame,
    }));
  }
  return result;
};
