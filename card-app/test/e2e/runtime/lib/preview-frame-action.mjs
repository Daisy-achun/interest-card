import fs from 'node:fs';
import path from 'node:path';
import { BROWSER_RESTARTED_HINT, addressReceipt, connectCdpClient, describeOpenPages, isCdpConnectionError, matchesExpectedTarget, validateBrowserSession, validateCdpUrl } from './cdp-client.mjs';
import { randomUUID } from 'node:crypto';
import { collectDocumentIdentity, getDocumentRoute, selectPreviewDocuments } from './preview-document.mjs';
import { collectPcSdkControls, inMainWorld } from './pcsdk-dom.mjs';

export { matchesExpectedTarget } from './cdp-client.mjs';

const WIDGET_URL = /\/card_preview\/|^about:srcdoc$/u;
const LANDING_URL = /^blob:https?:.*#path=/u;
const FEED_HOST_URL = /\/ability\/feed-card\/preview(?:[/?#]|$)/u;
const SUPPORTED_OPS = new Set(['click', 'tap', 'fill', 'scroll', 'wait']);
const SUPPORTED_TARGETS = new Set(['selector', 'text', 'test-id']);
const SUPPORTED_SCOPES = new Set(['interest-card', 'landing-page', 'feed-host']);
const READ_ONLY_HINT = '; read visible text/layout with inspect-preview-state --with-text or --selectors-json';
const UNSUPPORTED_OP_HINTS = {
  eval: READ_ONLY_HINT, evaluate: READ_ONLY_HINT, inspect: READ_ONLY_HINT, read: READ_ONLY_HINT,
  'read-text': READ_ONLY_HINT, snapshot: READ_ONLY_HINT,
  screenshot: '; add "capture":{"output":"/abs/path.png"} to an action, or use preview-session capture',
};

// Accepts the wait-duration spellings callers send in practice and folds them into the canonical ms field.
export const normalizeAction = action => {
  if (!action || typeof action !== 'object' || Array.isArray(action) || action.op !== 'wait' || action.ms !== undefined) {
    return action;
  }
  const { waitMs, wait, duration, value, target, ...rest } = action;
  const ms = [waitMs, wait, duration, value, target?.ms, target].find(candidate => Number.isInteger(candidate));
  return ms === undefined ? action : { ...rest, ms };
};

export const isWidgetDocument = ({ targetUrl = '', frameUrl = '', documentUrl = '', hasWidgetRoot = false }) =>
  WIDGET_URL.test(targetUrl) ||
  WIDGET_URL.test(frameUrl) ||
  WIDGET_URL.test(documentUrl) ||
  hasWidgetRoot;

export const isLandingDocument = ({
  targetUrl = '',
  documentUrl = '',
  frameElementUrl = '',
  hasLandingRoot = false,
  hasLandingFrame = false,
}) =>
  !FEED_HOST_URL.test(targetUrl) && (
    LANDING_URL.test(documentUrl) ||
    LANDING_URL.test(frameElementUrl) ||
    hasLandingRoot ||
    hasLandingFrame
  );

export const isFeedHostDocument = ({ targetUrl = '', frameUrl = '', documentUrl = '' }) =>
  FEED_HOST_URL.test(targetUrl) || FEED_HOST_URL.test(frameUrl) || FEED_HOST_URL.test(documentUrl);

export const addFrameOffset = (rect, offsets = []) => ({
  x: rect.x + rect.width / 2 + offsets.reduce((sum, offset) => sum + offset.x, 0),
  y: rect.y + rect.height / 2 + offsets.reduce((sum, offset) => sum + offset.y, 0),
});

export const orderFramesForAction = (frames, scope) =>
  scope === 'landing-page'
    ? frames
      .map((frame, index) => ({ ...frame, originalIndex: index }))
      .sort((left, right) => {
        const leftLanding = LANDING_URL.test(left.url ?? '') ? 1 : 0;
        const rightLanding = LANDING_URL.test(right.url ?? '') ? 1 : 0;
        return rightLanding - leftLanding || right.originalIndex - left.originalIndex;
      })
      .map(({ originalIndex: _originalIndex, ...frame }) => frame)
    : frames;

export const compareActionCandidates = (left, right) =>
  Number(right.actionable) - Number(left.actionable) ||
  (left.actionable ? right.area - left.area : left.textLength - right.textLength) ||
  (left.actionable ? left.textLength - right.textLength : left.area - right.area);

export const isFeedActionNavigationMessage = message =>
  message?.type === 'FEED_CARD_PREVIEW:CLICK_BUTTON' &&
  message?.payload?.btnType === 'action';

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

export const validateAction = action => {
  const errors = [];
  if (!action || typeof action !== 'object' || Array.isArray(action)) return ['action must be an object'];
  if (action.scope !== undefined && !SUPPORTED_SCOPES.has(action.scope)) {
    errors.push('scope must be interest-card, landing-page or feed-host');
  }
  if (!SUPPORTED_OPS.has(action.op)) errors.push(`op must be click, fill, scroll or wait; tap supports bound Canvas only${UNSUPPORTED_OP_HINTS[action.op] ?? ''}`);
  if (action.op === 'tap' && (!action.target?.backendNodeId || !action.documentNodeId ||
      ![action.point?.x, action.point?.y].every(value => Number.isFinite(value) && value >= 0 && value < 1))) {
    errors.push('tap requires a bound Canvas node and relative point x,y in [0,1)');
  }
  for (const field of ['expectedRoute', 'frameId', 'pageTargetId']) {
    if (action[field] !== undefined && (typeof action[field] !== 'string' || !action[field].trim())) {
      errors.push(`${field} must be a non-empty string`);
    }
  }
  if (action.expectedRoute !== undefined && !/^\/?pages\/[^?#]+/u.test(action.expectedRoute)) {
    errors.push('expectedRoute must be a pages/... route');
  }
  if (action.op === 'scroll' && action.deltaY !== undefined && !Number.isFinite(action.deltaY)) {
    errors.push('deltaY must be numeric');
  }
  if (action.op === 'scroll' && action.position !== undefined && !['top', 'bottom'].includes(action.position)) {
    errors.push('position must be top or bottom');
  }
  if (action.op === 'scroll' && action.position !== undefined && action.deltaY !== undefined) {
    errors.push('scroll uses either position or deltaY, not both');
  }
  if (action.block !== undefined && !['start', 'center', 'end', 'nearest'].includes(action.block)) {
    errors.push('block must be start, center, end or nearest');
  }
  if (action.op === 'wait' && (!Number.isInteger(action.ms) || action.ms < 1 || action.ms > 30000)) {
    errors.push('wait ms must be an integer from 1 to 30000');
  }
  if (action.op === 'wait' && action.capture) {
    errors.push('wait does not support capture; use pcsdk wait ... --screenshot');
  }
  if (action.target?.occurrence !== undefined &&
      (!Number.isInteger(action.target.occurrence) || action.target.occurrence < 0)) {
    errors.push('target.occurrence must be a non-negative integer');
  }
  if (action.op === 'click' || action.op === 'fill' || action.op === 'tap') {
    if (!action.target || typeof action.target !== 'object') errors.push('target is required');
    else {
      if (!SUPPORTED_TARGETS.has(action.target.by)) {
        errors.push('target.by must be selector, text or test-id; resolve semantic-role from the functional plan first');
      }
      if (typeof action.target.value !== 'string' || !action.target.value.trim()) {
        errors.push('target.value is required');
      }
    }
  }
  if (action.op === 'scroll' && action.target !== undefined) {
    if (!action.target || typeof action.target !== 'object') errors.push('scroll target must be an object');
    else {
      if (!SUPPORTED_TARGETS.has(action.target.by)) {
        errors.push('scroll target.by must be selector, text or test-id');
      }
      if (typeof action.target.value !== 'string' || !action.target.value.trim()) {
        errors.push('scroll target.value is required');
      }
    }
  }
  if (action.op === 'fill' && typeof action.value !== 'string') errors.push('fill value must be a string');
  if (action.capture && (typeof action.capture.output !== 'string' || !action.capture.output.endsWith('.png') ||
      !Number.isInteger(action.capture.delayMs ?? 0) || (action.capture.delayMs ?? 0) < 0 ||
      (action.capture.delayMs ?? 0) > 30000)) {
    errors.push('capture requires output.png and integer delayMs from 0 to 30000');
  }
  if (action.op === 'scroll' && action.target === undefined &&
      !['top', 'bottom'].includes(action.position) && !Number.isFinite(action.deltaY)) {
    errors.push('scroll requires a target, position top/bottom or numeric deltaY');
  }
  return errors;
};

const flattenFrameTree = (frameTree, parentFrameId = null) => {
  if (!frameTree?.frame) return [];
  return [
    { frameId: frameTree.frame.id, parentFrameId, url: frameTree.frame.url },
    ...(frameTree.childFrames ?? []).flatMap(child => flattenFrameTree(child, frameTree.frame.id)),
  ];
};

export const actionExpression = action => `(async () => {
  const action = ${JSON.stringify(action)};
  const identity = (${collectDocumentIdentity.toString()})();
  if (action.inspectOnly) return { ...identity, frameVisible: identity.frameVisible && (!action.activeOnly || identity.isActivePage !== false) };
  if (action.activeOnly && identity.isActivePage === false) return { ok: false, reason: 'stale-document' };
  if (action.documentUrl && identity.documentUrl !== action.documentUrl) {
    return { ok: false, reason: 'stale-document' };
  }
  if (action.target?.signature) {
    const controls = (${collectPcSdkControls.toString()})(true);
    const matches = controls.filter(control => control.selector === action.target.value);
    if (matches.length !== 1 || matches[0].signature !== action.target.signature || matches[0].disabled ||
        (action.target.backendNodeId && matches[0].element !== this)) {
      return { ok: false, reason: 'stale-target' };
    }
  }
  if (identity.frameVisible === false) return { ok: false, reason: 'target-document-hidden' };
  if (action.expectedRoute) {
    const route = new URLSearchParams(new URL(identity.documentUrl.replace(/^blob:/, '')).hash.slice(1)).get('path') ||
      (identity.frameElementUrl ? new URLSearchParams(new URL(identity.frameElementUrl.replace(/^blob:/, '')).hash.slice(1)).get('path') : '');
    if (String(route || '').split('?')[0].replace(/^\\/+/, '') !== action.expectedRoute.replace(/^\\/+/, '')) {
      return { ok: false, reason: 'target-document-route-changed' };
    }
  }
  const documentUrl = window.location.href;
  const frameElementUrl = window.frameElement?.src || '';
  const hasWidgetRoot = Boolean(document.querySelector('.widget-root'));
  const hasLandingRoot = Boolean(document.querySelector('.taro_page_show,.taro_page'));
  const hasLandingFrame = Array.from(document.querySelectorAll('iframe')).some(frame =>
    (${LANDING_URL.toString()}).test(frame.src || '')
  );
  const isTargetDocument = action.scope === 'landing-page'
    ? (${LANDING_URL.toString()}).test(documentUrl) ||
      (${LANDING_URL.toString()}).test(frameElementUrl) ||
      hasLandingRoot
    : action.scope === 'feed-host'
      ? (${FEED_HOST_URL.toString()}).test(documentUrl)
      : (${WIDGET_URL.toString()}).test(documentUrl) || hasWidgetRoot;
  if (!isTargetDocument) {
    return {
      ok: false,
      reason: 'not-target-document',
      documentUrl,
      frameElementUrl,
      hasWidgetRoot,
      hasLandingRoot,
      hasLandingFrame,
    };
  }
  const visible = element => {
    if (!(element instanceof Element)) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    for (let current = element; current; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  const roots = [document];
  for (let index = 0; index < roots.length; index += 1) {
    for (const element of roots[index].querySelectorAll('*')) {
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }
  const all = selector => roots.flatMap(root => Array.from(root.querySelectorAll(selector)));
  const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
  const actionableAncestor = element => {
    for (let current = element; current; current = current.parentElement) {
      const propsKey = Object.keys(current).find(key => key.startsWith('__reactProps$'));
      if (current.matches('button,a,[role="button"],[role="tab"],[onclick],[data-slot="button"],[data-slot$="-trigger"],[data-slot$="-close"],.tt-_-button') ||
          (propsKey && typeof current[propsKey]?.onClick === 'function')) return current;
    }
    return null;
  };
  const compareActionCandidates = ${compareActionCandidates.toString()};
  const candidates = () => {
    if (action.target.backendNodeId) return this?.isConnected && this.ownerDocument === document ? [this] : [];
    if (action.target.by === 'selector' && action.target.value.includes(' >>> ')) {
      let contexts = [document];
      const segments = action.target.value.split(' >>> ');
      for (const [index, segment] of segments.entries()) {
        const matches = contexts.flatMap(root => Array.from(root.querySelectorAll(segment)));
        if (index === segments.length - 1) return matches;
        contexts = matches.map(element => element.shadowRoot).filter(Boolean);
      }
    }
    if (action.target.by === 'selector') return all(action.target.value);
    if (action.target.by === 'test-id') return all('[data-testid="' + CSS.escape(action.target.value) + '"]');
    const pool = all('*').filter(element =>
      !element.matches('html,body,head,script,style,link,meta') &&
      visible(element) && normalize(element.innerText || (element.children.length === 0 ? element.textContent : element.value))
    );
    const expected = normalize(action.target.value);
    const textOf = element => normalize(element.innerText || (element.children.length === 0 ? element.textContent : element.value));
    const exact = pool.filter(element => textOf(element) === expected);
    const matches = exact.length
      ? exact
      : pool.filter(element => textOf(element).includes(expected));
    return matches.sort(
      (left, right) => compareActionCandidates(
        {
          actionable: Boolean(actionableAncestor(left)),
          area: left.getBoundingClientRect().width * left.getBoundingClientRect().height,
          textLength: normalize(left.innerText || left.textContent || left.value).length,
        },
        {
          actionable: Boolean(actionableAncestor(right)),
          area: right.getBoundingClientRect().width * right.getBoundingClientRect().height,
          textLength: normalize(right.innerText || right.textContent || right.value).length,
        },
      ),
    );
  };
  if (action.op === 'scroll') {
    const viewportVisible = element => {
      const rect = element.getBoundingClientRect();
      return rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
    };
    // Standards-mode documents scroll through scrollingElement (html); an overflow:auto body whose
    // html stays overflow:visible only propagates to the viewport and its own scrollTop stays 0.
    const viewportScroller = element => element === document.scrollingElement ||
      (element === document.body && document.scrollingElement === document.documentElement &&
        getComputedStyle(document.documentElement).overflowY === 'visible');
    const scrollable = element => {
      if (!element || !visible(element) || element.scrollHeight <= element.clientHeight + 1) return false;
      const overflow = getComputedStyle(element).overflowY;
      return viewportScroller(element)
        ? !['hidden', 'clip'].includes(overflow)
        : ['auto', 'scroll', 'overlay'].includes(overflow);
    };
    const resolveScroller = element => viewportScroller(element) && document.scrollingElement
      ? document.scrollingElement : element;
    const snapshot = element => ({
      scrollTop: element.scrollTop, scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight, tag: element.tagName,
      className: String(element.className || '').slice(0, 200),
    });
    const settle = () => new Promise(resolve => {
      const timer = setTimeout(resolve, 100);
      requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
    });
    const hasDistance = action.position !== undefined || action.deltaY !== undefined;
    if (action.target && !hasDistance) {
      const occurrence = Number.isInteger(action.target.occurrence) ? action.target.occurrence : 0;
      const matchedElement = candidates().filter(visible)[occurrence];
      if (!matchedElement) return { ok: false, reason: 'visible-target-not-found' };
      const beforeRect = matchedElement.getBoundingClientRect();
      matchedElement.scrollIntoView({ block: action.block || 'center', inline: 'nearest', behavior: 'instant' });
      await settle();
      const rect = matchedElement.getBoundingClientRect();
      return {
        ok: viewportVisible(matchedElement),
        reason: viewportVisible(matchedElement) ? undefined : 'scroll-target-outside-viewport',
        op: action.op,
        scrollMode: 'target',
        documentUrl,
        frameElementUrl,
        hasWidgetRoot,
        hasLandingRoot,
        hasLandingFrame,
        targetVisible: viewportVisible(matchedElement),
        moved: rect.x !== beforeRect.x || rect.y !== beforeRect.y,
        tag: matchedElement.tagName,
        text: normalize(matchedElement.innerText || matchedElement.textContent || matchedElement.value).slice(0, 160),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    }
    let scrolling;
    if (action.target) {
      const occurrence = Number.isInteger(action.target.occurrence) ? action.target.occurrence : 0;
      const matchedElement = candidates().filter(visible)[occurrence];
      if (!matchedElement) return { ok: false, reason: 'visible-target-not-found' };
      for (let current = matchedElement; current; current = current.parentElement) {
        if (scrollable(current)) { scrolling = current; break; }
      }
      if (!scrolling && !matchedElement.matches('html,body')) {
        return { ok: false, reason: 'target-scroll-container-not-found' };
      }
    }
    if (!scrolling) {
      const containers = [...new Set([...all('*'), document.scrollingElement].map(resolveScroller))]
        .filter(element => scrollable(element) && (viewportScroller(element) || viewportVisible(element)))
        .map(element => {
          const rect = element.getBoundingClientRect();
          return { element, area: viewportScroller(element) ? innerWidth * innerHeight :
            Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0)) *
            Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0)) };
        }).sort((left, right) => right.area - left.area);
      if (containers.length > 1 && containers[0].area === containers[1].area &&
          !containers[0].element.contains(containers[1].element) &&
          !containers[1].element.contains(containers[0].element)) {
        return { ok: false, reason: 'ambiguous-scroll-container', containers: containers.map(item => snapshot(item.element)) };
      }
      scrolling = containers[0]?.element;
    }
    if (!scrolling) return { ok: false, reason: 'scroll-container-not-found' };
    scrolling = resolveScroller(scrolling);
    const before = snapshot(scrolling);
    const maximum = Math.max(0, scrolling.scrollHeight - scrolling.clientHeight);
    const desired = action.position === 'top' ? 0 : action.position === 'bottom'
      ? maximum : Math.max(0, Math.min(maximum, scrolling.scrollTop + action.deltaY));
    scrolling.scrollTo({ top: desired, behavior: 'instant' });
    await settle();
    const after = snapshot(scrolling);
    const reached = Math.abs(after.scrollTop - desired) <= 1;
    return {
      ok: reached,
      reason: reached ? undefined : 'scroll-position-not-applied',
      op: action.op,
      scrollMode: 'container',
      documentUrl,
      frameElementUrl,
      hasWidgetRoot,
      hasLandingRoot,
      hasLandingFrame,
      ...after,
      before,
      after,
      moved: Math.abs(after.scrollTop - before.scrollTop) > 1,
      atBoundary: after.scrollTop <= 1 || Math.abs(after.scrollTop - maximum) <= 1,
      requestedScrollTop: desired,
    };
  }
  const occurrence = Number.isInteger(action.target.occurrence) ? action.target.occurrence : 0;
  const matchedElement = candidates().filter(visible)[occurrence];
  if (!matchedElement) return { ok: false, reason: 'visible-target-not-found' };
  const element = action.op === 'click' && !action.target.signature
    ? actionableAncestor(matchedElement) || matchedElement
    : matchedElement;
  if (element.matches(':disabled') || element.closest('[inert],[aria-disabled=true]')) {
    return { ok: false, reason: 'target-disabled' };
  }
  if (action.op === 'fill' && element.readOnly) return { ok: false, reason: 'target-readonly' };
  if (action.op === 'fill' && !element.matches('input,textarea') && !element.isContentEditable) {
    return { ok: false, reason: 'target-not-editable' };
  }
  if (action.op === 'fill' && element.matches('input[type=number]') &&
      action.value !== '' && !Number.isFinite(Number(action.value))) {
    return { ok: false, reason: 'invalid-number-input' };
  }
  if (action.op === 'tap' && !element.matches('canvas')) return { ok: false, reason: 'target-not-canvas' };
  if ((action.op === 'click' || action.op === 'tap') && !action.pointerCheckOnly) {
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    let previous = '';
    let stable = 0;
    const deadline = Math.min(Date.now() + 1200, action.preparationDeadline ?? Infinity);
    while (Date.now() < deadline && stable < 2) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 50);
        requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
      });
      if (!element.isConnected || !visible(element)) return { ok: false, reason: 'stale-target' };
      const bounds = element.getBoundingClientRect();
      const signature = JSON.stringify([bounds.x, bounds.y, bounds.width, bounds.height]);
      stable = signature === previous ? stable + 1 : 0;
      previous = signature;
    }
    if (stable < 2) return { ok: false, reason: 'target-not-stable' };
  }
  const rect = element.getBoundingClientRect();
  if (action.op === 'click' || action.op === 'tap') {
    if (action.target?.signature) {
      const current = (${collectPcSdkControls.toString()})(true).find(control => control.element === element);
      if (!current || current.disabled || current.signature !== action.target.signature) {
        return { ok: false, reason: 'stale-target' };
      }
    }
    const left = Math.max(0, rect.left);
    const right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top);
    const bottom = Math.min(innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return { ok: false, reason: 'target-outside-viewport' };
    const point = action.op === 'tap'
      ? { x: rect.left + rect.width * action.point.x, y: rect.top + rect.height * action.point.y }
      : { x: (left + right) / 2, y: (top + bottom) / 2 };
    if (point.x < left || point.x >= right || point.y < top || point.y >= bottom) {
      return { ok: false, reason: 'target-point-outside-viewport' };
    }
    let hit = document.elementFromPoint(point.x, point.y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(point.x, point.y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    if (!hit || (hit !== element && !element.contains(hit))) {
      return { ok: false, reason: 'target-covered-or-outside-viewport', documentUrl, frameElementUrl };
    }
    if (action.scope === 'feed-host' && !action.pointerCheckOnly) {
      window.__microappAuditFeedActionMessages = [];
      if (!window.__microappAuditFeedActionHandler) {
        window.__microappAuditFeedActionHandler = event => {
          const message = event.data;
          if (${isFeedActionNavigationMessage.toString()}(message)) {
            window.__microappAuditFeedActionMessages.push({
              type: message.type,
              payload: message.payload,
              origin: event.origin,
            });
          }
        };
        window.addEventListener('message', window.__microappAuditFeedActionHandler);
      }
    }
    return {
      ok: true,
      op: action.op,
      pendingPointer: true,
      documentUrl,
      frameElementUrl,
      hasWidgetRoot,
      hasLandingRoot,
      hasLandingFrame,
      tag: element.tagName,
      text: normalize(element.innerText || element.textContent || element.value).slice(0, 160),
      matchedTag: matchedElement.tagName,
      rect: { x: point.x, y: point.y, width: 0, height: 0 },
    };
  }
  if (action.op === 'fill') {
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    element.focus();
    if (element.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } else if (typeof element.select === 'function') element.select();
    else if (typeof element.setSelectionRange === 'function') {
      element.setSelectionRange(0, String(element.value || '').length);
    }
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    if (focused !== element) return { ok: false, reason: 'target-focus-changed' };
  }
  return {
    ok: true,
    op: action.op,
    documentUrl,
    frameElementUrl,
    hasWidgetRoot,
    hasLandingRoot,
    hasLandingFrame,
    pendingInput: action.op === 'fill',
    tag: element.tagName,
    text: normalize(element.innerText || element.textContent || element.value).slice(0, 160),
    value: 'value' in element ? element.value : undefined,
    matchedTag: matchedElement.tagName,
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  };
})()`;

const readFeedActionNavigationMessages = `(() => {
  const messages = window.__microappAuditFeedActionMessages || [];
  if (window.__microappAuditFeedActionHandler) {
    window.removeEventListener('message', window.__microappAuditFeedActionHandler);
    delete window.__microappAuditFeedActionHandler;
  }
  delete window.__microappAuditFeedActionMessages;
  return messages;
})()`;

const getPointerPoint = async (client, sessionId, frame, framesById, rect) => {
  let point = addFrameOffset(rect);
  let current = frame;
  while (current?.parentFrameId) {
    sessionId = framesById.get(current.parentFrameId)?.sessionId ?? sessionId;
    const { backendNodeId } = await client.call('DOM.getFrameOwner', {
      frameId: current.frameId,
    }, sessionId);
    const { object } = await client.call('DOM.resolveNode', { backendNodeId }, sessionId);
    try {
      const result = await client.call('Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: `function(point) {
          const rect = this.getBoundingClientRect();
          const scaleX = this.offsetWidth ? rect.width / this.offsetWidth : 1;
          const scaleY = this.offsetHeight ? rect.height / this.offsetHeight : 1;
          const x = rect.x + (this.clientLeft + point.x) * scaleX;
          const y = rect.y + (this.clientTop + point.y) * scaleY;
          return { x, y, covered: this.ownerDocument.elementFromPoint(x, y) !== this };
        }`,
        arguments: [{ value: point }],
        returnByValue: true,
      }, sessionId);
      point = result?.result?.value;
      if (!point || point.covered) throw new Error('target-frame-covered-or-outside-viewport');
    } finally {
      await client.call('Runtime.releaseObject', { objectId: object.objectId }, sessionId).catch(() => {});
    }
    current = framesById.get(current.parentFrameId);
  }
  return { x: point.x, y: point.y };
};

const evaluateBoundAction = (client, sessionId, contextId, action) => {
  if (!action.target?.backendNodeId) {
    return client.call('Runtime.evaluate', {
      expression: actionExpression(action), contextId, returnByValue: true, awaitPromise: true,
    }, sessionId);
  }
  return inMainWorld(client, sessionId, contextId, async (_documentId, documentNodeId) => {
    if (action.documentNodeId && action.documentNodeId !== documentNodeId) {
      return { result: { value: { ok: false, reason: 'stale-document' } } };
    }
    let object;
    try {
      ({ object } = await client.call('DOM.resolveNode', { backendNodeId: action.target.backendNodeId }, sessionId));
      return await client.call('Runtime.callFunctionOn', {
        objectId: object.objectId, functionDeclaration: `function() { return ${actionExpression(action)}; }`,
        returnByValue: true, awaitPromise: true,
      }, sessionId);
    } finally {
      if (object?.objectId) await client.call('Runtime.releaseObject', { objectId: object.objectId }, sessionId).catch(() => {});
    }
  });
};

export const runPreviewFrameAction = async (cdpUrl, action, expectedTargetUrl = '', {
  timeoutMs = 30000 + (action?.capture?.delayMs ?? 0),
  browserSession, onProgress = () => {}, onWriteStart = () => {},
} = {}) => {
  const errors = validateAction(action);
  if (errors.length) throw new Error(errors.join('; '));
  if (action.scope === 'landing-page' && FEED_HOST_URL.test(expectedTargetUrl)) {
    throw new Error('Feed is not a landing-page target; open landingPreviewUrl after the CTA bridge');
  }
  if (action.op === 'wait' && !browserSession) {
    await new Promise(resolve => setTimeout(resolve, action.ms));
    return { ok: true, op: 'wait', ms: action.ms };
  }
  const operation = { id: randomUUID(), op: action.op, startedAt: new Date().toISOString(),
    stage: 'validate-session', outcome: 'not-dispatched' };
  let client;
  try {
    client = await connectCdpClient(validateCdpUrl(cdpUrl), undefined, { timeoutMs, browserSession });
    if (['click', 'tap', 'fill'].includes(action.op) && browserSession?.lastOperation?.outcome === 'unknown') {
      throw Object.assign(new Error('Previous action result is unknown; inspect the business result before rebuilding, do not replay it'),
        { code: 'ACTION_RESULT_UNKNOWN' });
    }
    if (browserSession?.ownedTabId) action = { ...action, pageTargetId: browserSession.ownedTabId };
    if (action.op === 'wait') {
      await new Promise(resolve => setTimeout(resolve, action.ms));
      await validateBrowserSession(client, browserSession);
      return { ok: true, op: 'wait', ms: action.ms };
    }
    const result = await performFrameAction(client, {
      ...action, preparationDeadline: Date.parse(operation.startedAt) + Math.max(0, timeoutMs - 250),
    }, expectedTargetUrl, operation, onProgress, onWriteStart);
    return { ...result, operation, ...addressReceipt(client) };
  } catch (error) {
    error.diagnostics = { ...error.diagnostics, operation };
    throw error;
  } finally {
    client?.close();
  }
};

const performFrameAction = async (client, action, expectedTargetUrl, operation, onProgress, onWriteStart) => {
  const attempts = [];
  const progress = (stage, outcome = operation.outcome) => {
    Object.assign(operation, { stage, outcome });
    onProgress({ ...operation });
  };
  try {
    await client.call('Target.setDiscoverTargets', { discover: true });
    const { targetInfos = [] } = await client.call('Target.getTargets');
    const pageTargets = targetInfos.filter(item => item.type === 'page' &&
      matchesExpectedTarget(item.url ?? '', expectedTargetUrl) &&
      (!action.pageTargetId || item.targetId === action.pageTargetId));
    if (pageTargets.length === 0) {
      return { ok: false, reason: client.addressChanged ? 'browser-restarted' : 'page-target-not-found',
        hint: client.addressChanged ? BROWSER_RESTARTED_HINT
          : 'open the full expected URL in this session first, or pass the URL the page actually shows',
        openPages: describeOpenPages(targetInfos), pageTargets: [], attempts };
    }
    for (const target of targetInfos.filter(
      item =>
        item.type === 'page' &&
        matchesExpectedTarget(item.url ?? '', expectedTargetUrl) &&
        (!action.pageTargetId || item.targetId === action.pageTargetId),
    )) {
      let sessionId;
      const attachedSessions = new Set();
      try {
        ({ sessionId } = await client.call('Target.attachToTarget', { targetId: target.targetId, flatten: true }));
        attachedSessions.add(sessionId);
        if (target.type === 'page') await client.call('Page.bringToFront', {}, sessionId);
        const pageSessionId = sessionId;
        const targets = [target];
        const queued = new Set([target.targetId]);
        const framesById = new Map();
        const documents = [];
        const contexts = new Map();
        for (const currentTarget of targets) {
          const currentSessionId = currentTarget === target ? pageSessionId :
            (await client.call('Target.attachToTarget', { targetId: currentTarget.targetId, flatten: true })).sessionId;
          attachedSessions.add(currentSessionId);
          const { frameTree } = await client.call('Page.getFrameTree', {}, currentSessionId);
          const frames = flattenFrameTree(frameTree, currentTarget.parentFrameId ?? null);
          for (const frame of frames) framesById.set(frame.frameId, { ...frame, sessionId: currentSessionId });
          const frameIds = new Set(frames.map(frame => frame.frameId));
          for (const child of targetInfos.filter(item => item.type === 'iframe' && frameIds.has(item.parentFrameId))) {
            if (queued.has(child.targetId)) continue;
            queued.add(child.targetId);
            targets.push(child);
          }
          for (const frame of frames) {
            if (targets.some(item => item !== currentTarget && item.targetId === frame.frameId)) continue;
            const sessionId = currentSessionId;
            const { executionContextId } = await client.call('Page.createIsolatedWorld', {
              frameId: frame.frameId,
              worldName: `interest-card-browser-action-${frame.frameId}`,
              grantUniveralAccess: false,
            }, sessionId);
            contexts.set(frame.frameId, { executionContextId, sessionId });
            const identity = await client.call('Runtime.evaluate', {
              expression: actionExpression({ ...action, inspectOnly: true }),
              contextId: executionContextId,
              returnByValue: true,
              awaitPromise: true,
            }, sessionId);
            const document = identity?.result?.value;
            if (!document || document.reason === 'not-target-document') continue;
            let frameVisible = document.frameVisible;
            if (frameVisible && frame.parentFrameId && document.viewport) {
              try {
                await getPointerPoint(client, sessionId, frame, framesById, {
                  x: 0, y: 0, ...document.viewport,
                });
              } catch (error) {
                if (isCdpConnectionError(error)) throw error;
                frameVisible = false;
              }
            }
            documents.push({ ...document, frameVisible, frameId: frame.frameId,
              targetId: currentTarget.targetId, pageTargetId: target.targetId, targetUrl: target.url,
              frameUrl: frame.url });
          }
        }
        const selection = selectPreviewDocuments(documents, action.scope ?? 'interest-card', action);
        if (pageTargets.length > 1) {
          return { ok: false, reason: 'ambiguous-page-target',
            pageTargets: pageTargets.map(item => ({ targetId: item.targetId, url: item.url })), attempts };
        }
        if (selection.reason) {
          attempts.push({ targetId: target.targetId, ok: false, reason: selection.reason,
            candidates: selection.candidates });
          continue;
        }
        for (const document of selection.documents) {
          const { targetInfos: currentTargets = [] } = await client.call('Target.getTargets');
          if (!currentTargets.some(current => current.targetId === target.targetId &&
              matchesExpectedTarget(current.url, expectedTargetUrl))) {
            throw Object.assign(new Error('Preview target changed before dispatch; rebuild the session'), { code: 'SESSION_STALE' });
          }
          const frame = framesById.get(document.frameId);
          const { executionContextId, sessionId } = contexts.get(frame.frameId);
          progress('prepare-action', 'unknown');
          if (['click', 'tap', 'fill'].includes(action.op)) onWriteStart({ ...operation });
          const evaluated = await evaluateBoundAction(client, sessionId, executionContextId, action);
          let value = evaluated?.result?.value ?? { ok: false, reason: 'no-result' };
          if (evaluated.exceptionDetails) value = { ok: false, reason: 'action-evaluation-error' };
          if (value.ok && value.pendingPointer) {
            progress('locate-pointer', 'not-dispatched');
            const point = await getPointerPoint(client, sessionId, frame, framesById, value.rect);
            await client.call('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x: point.x,
              y: point.y,
            }, pageSessionId);
            const rechecked = await evaluateBoundAction(client, sessionId, executionContextId, { ...action, pointerCheckOnly: true });
            const checked = rechecked.result?.value;
            if (!checked?.ok || !checked.rect) {
              progress('action-rejected', 'not-dispatched');
              return { ok: false, reason: checked?.reason || 'target-changed-before-dispatch', operation, attempts };
            }
            const freshPoint = await getPointerPoint(client, sessionId, frame, framesById, checked.rect);
            if (Math.abs(freshPoint.x - point.x) > 1 || Math.abs(freshPoint.y - point.y) > 1) {
              progress('action-rejected', 'not-dispatched');
              return { ok: false, reason: 'target-moved-before-dispatch', operation, attempts };
            }
            if (action.op === 'tap') {
              progress('touch-started', 'unknown');
              await client.call('Input.dispatchTouchEvent', {
                type: 'touchStart', touchPoints: [{ x: point.x, y: point.y, id: 0 }],
              }, pageSessionId);
              progress('touch-ended', 'unknown');
              await client.call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, pageSessionId);
            } else {
              progress('mouse-pressed', 'unknown');
              await client.call('Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x: point.x,
                y: point.y,
                button: 'left',
                buttons: 1,
                clickCount: 1,
              }, pageSessionId);
              progress('mouse-released', 'unknown');
              await client.call('Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x: point.x,
                y: point.y,
                button: 'left',
                buttons: 0,
                clickCount: 1,
              }, pageSessionId);
            }
            progress('action-confirmed', 'confirmed');
            value = {
              ...value,
              pendingPointer: false,
              dispatchMethod: action.op === 'tap' ? 'cdp-touch' : 'cdp-pointer',
              point,
            };
            if (action.scope === 'feed-host') {
              await new Promise(resolve => setTimeout(resolve, 500));
              const observed = await client.call('Runtime.evaluate', {
                expression: readFeedActionNavigationMessages,
                contextId: executionContextId,
                returnByValue: true,
              }, sessionId);
              const navigationMessages = observed?.result?.value ?? [];
              value = {
                ...value,
                navigationMessages,
                navigationSignal: navigationMessages.length > 0
                  ? 'feed-action-bridge'
                  : undefined,
              };
            }
          }
          if (value.ok && value.pendingInput) {
            progress('insert-text', 'unknown');
            if (action.value === '') {
              await client.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, sessionId);
              await client.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, sessionId);
            } else {
              await client.call('Input.insertText', { text: action.value }, sessionId);
            }
            progress('confirm-input', 'unknown');
            const confirmed = await client.call('Runtime.evaluate', {
              expression: `(() => {
                let element = document.activeElement;
                while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
                const taroEventValue = element?.isContentEditable ? element.textContent : element?.value;
                return {
                  value: taroEventValue,
                  tag: element?.tagName,
                };
              })()`,
              contextId: executionContextId,
              returnByValue: true,
            }, sessionId);
            const inputState = confirmed?.result?.value ?? {};
            value = {
              ...value,
              ...inputState,
              ok: inputState.value === action.value,
              reason: inputState.value === action.value ? undefined : 'input-value-not-applied',
            };
          }
          if (value.ok) progress('action-confirmed', 'confirmed');
          else progress('action-rejected', ['no-result', 'action-evaluation-error'].includes(value.reason)
            ? 'unknown' : action.op === 'scroll' || value.pendingInput ? 'confirmed' : 'not-dispatched');
          if (value.ok && action.capture) {
            progress('capture');
            await new Promise(resolve => setTimeout(resolve, action.capture.delayMs ?? 0));
            const { data } = await client.call('Page.captureScreenshot', {
              format: 'png', captureBeyondViewport: false,
            }, pageSessionId);
            fs.mkdirSync(path.dirname(path.resolve(action.capture.output)), { recursive: true });
            fs.writeFileSync(action.capture.output, Buffer.from(data, 'base64'));
            value.captureOutput = path.resolve(action.capture.output);
          }
          const candidate = isWidgetDocument({
            targetUrl: target.url,
            frameUrl: frame.url,
            documentUrl: value.documentUrl,
            hasWidgetRoot: value.hasWidgetRoot,
          }) || isLandingDocument({
            documentUrl: value.documentUrl,
            frameElementUrl: value.frameElementUrl,
            hasLandingRoot: value.hasLandingRoot,
            hasLandingFrame: value.hasLandingFrame,
          }) || isFeedHostDocument({
            targetUrl: target.url,
            frameUrl: frame.url,
            documentUrl: value.documentUrl,
          });
          attempts.push({
            targetId: target.targetId,
            targetUrl: summarizeDocumentUrl(target.url),
            frameUrl: summarizeDocumentUrl(frame.url),
            frameId: frame.frameId,
            pageTargetId: target.targetId,
            renderedRoute: getDocumentRoute(document),
            ...value,
            documentUrl: summarizeDocumentUrl(value.documentUrl),
            frameElementUrl: summarizeDocumentUrl(value.frameElementUrl),
            candidate,
          });
          // Earlier non-matching documents are omitted on success so the receipt has a single ok field.
          if (value.ok) return {
            ok: true,
            match: attempts.at(-1),
            navigationSignal: value.navigationSignal,
            navigationMessages: value.navigationMessages,
            point: value.point,
            captureOutput: value.captureOutput,
            skippedAttempts: attempts.length - 1,
          };
        }
      } catch (error) {
        if (isCdpConnectionError(error) || error.code === 'SESSION_STALE' || operation.outcome !== 'not-dispatched') throw error;
        attempts.push({ targetId: target.targetId, targetUrl: target.url, ok: false, reason: error.message });
      } finally {
        for (const attachedSessionId of attachedSessions) {
          await client.call('Target.detachFromTarget', { sessionId: attachedSessionId }).catch(() => {});
        }
      }
    }
  } finally {
    client.close();
  }
  return { ok: false, attempts };
};
