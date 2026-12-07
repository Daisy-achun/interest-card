export const normalizePreviewRoute = value =>
  String(value ?? '').split('?')[0].replace(/^\/+/u, '').replace(/\/+$/u, '');

export const getDocumentRoute = document => {
  if (document.renderedRoute) return normalizePreviewRoute(document.renderedRoute);
  for (const value of [document.documentUrl, document.frameElementUrl, document.frameUrl]) {
    try {
      const url = new URL(String(value).replace(/^blob:/u, ''));
      const route = new URLSearchParams(url.hash.slice(1)).get('path');
      if (route) return normalizePreviewRoute(route);
    } catch {}
  }
  return '';
};

export const collectDocumentIdentity = () => {
  const visible = element => {
    if (!element) return true;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  let frameElement;
  try { frameElement = window.frameElement; } catch {}
  let ancestorsVisible = true;
  try {
    let currentWindow = window;
    while (currentWindow.frameElement) {
      if (!visible(currentWindow.frameElement)) { ancestorsVisible = false; break; }
      currentWindow = currentWindow.parent;
    }
  } catch {}
  const activeRoot = document.querySelector('.taro_page_show');
  const hiddenRoots = document.querySelectorAll('.taro_page_hide');
  let isActivePage = true;
  if (frameElement?.id?.startsWith('miniapp-frame-')) {
    const frames = Array.from(frameElement.ownerDocument.querySelectorAll('iframe[id^="miniapp-frame-"]')).filter(visible);
    isActivePage = frames.at(-1) === frameElement;
  }
  return {
    documentUrl: window.location.href,
    frameElementUrl: frameElement?.src || '',
    hasWidgetRoot: Boolean(document.querySelector('.widget-root')),
    hasLandingRoot: Boolean(document.querySelector('.taro_page_show,.taro_page')),
    hasLandingFrame: Boolean(document.querySelector('iframe[src^="blob:"]')),
    hasContent: Boolean(document.body?.innerText?.trim()),
    isActivePage,
    frameVisible: ancestorsVisible && innerWidth > 1 && innerHeight > 1 && visible(frameElement) &&
      (!activeRoot || visible(activeRoot)) && (!hiddenRoots.length || Boolean(activeRoot)),
    viewport: { width: innerWidth, height: innerHeight },
  };
};

export const selectPreviewDocuments = (documents, scope, {
  expectedRoute = '', frameId = '', pageTargetId = '',
} = {}) => {
  const candidates = documents.filter(document => {
    if (document.frameVisible === false) return false;
    if (frameId && document.frameId !== frameId) return false;
    if (pageTargetId && (document.pageTargetId ?? document.targetId) !== pageTargetId) return false;
    const ownerUrl = document.ownerPageUrl ?? document.targetUrl ?? '';
    const feed = /\/ability\/feed-card\/preview(?:[/?#]|$)/u.test(ownerUrl);
    const landing = getDocumentRoute(document) || document.hasLandingRoot;
    if (scope === 'landing-page') {
      return !feed && Boolean(landing) &&
        (!expectedRoute || getDocumentRoute(document) === normalizePreviewRoute(expectedRoute));
    }
    if (scope === 'feed-host') {
      return feed && /\/ability\/feed-card\/preview(?:[/?#]|$)/u.test(document.documentUrl ?? '');
    }
    return Boolean(document.hasWidgetRoot ||
      /\/card_preview\//u.test(document.documentUrl ?? '') ||
      (document.documentUrl === 'about:srcdoc' && !landing));
  });
  const content = candidates.filter(document => document.hasContent ?? Boolean(String(document.text ?? '').trim()));
  const pool = content.length ? content : candidates;
  const unique = [...new Map(pool.map(document => [
    `${document.pageTargetId ?? document.targetId}:${document.frameId ?? document.path ?? document.documentUrl}`,
    document,
  ])).values()];
  return {
    documents: unique.length === 1 ? unique : [],
    reason: unique.length > 1 ? 'ambiguous-target-document' : unique.length === 0 ? 'target-document-not-found' : '',
    candidates: unique.map(document => ({
      pageTargetId: document.pageTargetId ?? document.targetId,
      frameId: document.frameId,
      renderedRoute: getDocumentRoute(document),
      frameVisible: document.frameVisible,
    })),
  };
};
