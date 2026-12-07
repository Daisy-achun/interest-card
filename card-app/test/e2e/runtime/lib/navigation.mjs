import fs from 'node:fs';
import { boundPage, navigatePreview } from './session.mjs';
import { samePreviewPage } from './cdp-client.mjs';
import { buildLandingUrl } from './preview-session.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const bridgeKey = '__PCSDK_NAVIGATION__';

export const installNavigationObserver = key => {
  const previous = window[key];
  if (previous?.handler) window.removeEventListener('message', previous.handler, true);
  const state = { messages: [] };
  state.handler = event => {
    const widget = document.getElementById('opencard-preview-iframe');
    if (event.source !== window && event.source !== widget?.contentWindow) return;
    const message = event.data;
    if (message?.type !== 'FEED_CARD_PREVIEW:NAVIGATE_TO_MINIPROGRAM' &&
        !(message?.type === 'FEED_CARD_PREVIEW:CLICK_BUTTON' && message?.payload?.btnType === 'action')) return;
    state.messages.push({ type: message.type, payload: message.payload });
    if (state.messages.length > 10) state.messages.shift();
  };
  window[key] = state;
  window.addEventListener('message', state.handler, true);
  return true;
};

export const resolveLandingBridge = (session, messages) => {
  const message = messages.findLast(item => item.type === 'FEED_CARD_PREVIEW:NAVIGATE_TO_MINIPROGRAM') || messages.at(-1);
  if (!message) throw fail('NAVIGATION_NOT_OBSERVED', 'CTA produced no landing navigation signal; do not retry the click automatically');
  const payload = message.payload || {};
  const feed = JSON.parse(fs.readFileSync(session.feedFile, 'utf8'));
  const normalizeAppId = value => String(value ?? '').replace(/^tt/u, '');
  const expectedApp = normalizeAppId(feed.AppID ?? feed.appId);
  const actualApp = normalizeAppId(payload.associatedAppId ?? payload.appId);
  if (actualApp && actualApp !== expectedApp) {
    throw fail('EXTERNAL_APP_NAVIGATION', 'CTA targets another miniapp; do not substitute this project landing page');
  }
  if (payload.schema && !payload.startPage) {
    throw fail('UNSUPPORTED_NAVIGATION', 'CTA contains a schema without a verified local route; navigation is not confirmed');
  }
  return { url: payload.startPage ? buildLandingUrl(session.previewUrl, payload.startPage) : session.landingPreviewUrl,
    signal: message.type };
};

export const followLanding = async (session, options, dispatch, save) => {
  await boundPage(session, options.timeoutMs, async (client, sessionId) => {
    const result = await client.call('Runtime.evaluate', {
      expression: `(${installNavigationObserver.toString()})(${JSON.stringify(bridgeKey)})`, returnByValue: true,
    }, sessionId);
    if (result.exceptionDetails || result.result?.value !== true) {
      throw fail('NAVIGATION_OBSERVER_FAILED', 'Cannot observe navigation; no click dispatched');
    }
  });
  const receipt = await dispatch();
  if (!receipt.ok) return receipt;
  save({ lastOperation: receipt.operation });
  const deadline = Date.now() + options.timeoutMs;
  while (Date.now() < deadline) {
    const observed = await boundPage(session, Math.max(1, deadline - Date.now()), async (client, sessionId, target) => {
      if (samePreviewPage(target.url, session.landingPreviewUrl)) return { native: true };
      const value = await client.call('Runtime.evaluate', {
        expression: `window[${JSON.stringify(bridgeKey)}]?.messages || []`, returnByValue: true,
      }, sessionId);
      if (value.exceptionDetails || !Array.isArray(value.result?.value)) {
        throw fail('NAVIGATION_OBSERVER_FAILED', 'Navigation observation failed after click; do not repeat the click');
      }
      return { messages: value.result?.value || [] };
    });
    if (observed.native) return { ...receipt, navigation: { mode: 'native', from: 'feed', to: 'landing' } };
    if (observed.messages.length) {
      const bridge = resolveLandingBridge(session, observed.messages);
      const navigated = { ...session, landingPreviewUrl: bridge.url };
      try {
        await boundPage(session, Math.max(1, deadline - Date.now()), (client, sessionId) =>
          navigatePreview(navigated, { ...options, inputs: ['landing'] }, client, sessionId));
      } catch (error) {
        save({ landingPreviewUrl: bridge.url, lastOperation: navigated.lastOperation });
        throw error;
      }
      save({ landingPreviewUrl: bridge.url, lastOperation: navigated.lastOperation });
      return { ...receipt, operation: navigated.lastOperation,
        navigation: { mode: 'preview-bridge', signal: bridge.signal, from: 'feed', to: 'landing', nativeVerified: false } };
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw fail('NAVIGATION_NOT_OBSERVED', 'CTA produced no landing navigation signal; do not retry the click automatically');
};
