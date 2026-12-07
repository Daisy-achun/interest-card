import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { CdpClient, validateCdpUrl } from './cdp-client.mjs';

export const resolveBrowserEndpoint = (value = '') => {
  const port = process.env.BROWSER_REMOTE_DEBUGGING_PORT || '9222';
  const endpoint = new URL(value || `http://127.0.0.1:${port}`);
  if (!['http:', 'https:'].includes(endpoint.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
    !['', '/'].includes(endpoint.pathname)) {
    throw new Error('endpoint must be the loopback HTTP origin of the current browser, without credentials or a path');
  }
  return endpoint.origin;
};

const readProcess = pid => {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { pid: Number(pid), state: fields[0], parentPid: Number(fields[1]), startTicks: fields[19] };
  } catch {
    return { pid: Number(pid), exists: false };
  }
};

const collectDiagnostics = remainingMs => {
  const diagnostics = {};
  try {
    const pid = fs.readFileSync('/var/run/gem/browser.pid', 'utf8').trim();
    if (/^[1-9][0-9]*$/u.test(pid)) diagnostics.browserProcess = readProcess(pid);
  } catch {}
  if (remainingMs > 100 && process.env.DISPLAY) {
    const result = spawnSync('xdpyinfo', [], {
      encoding: 'utf8', timeout: Math.min(1500, remainingMs), killSignal: 'SIGKILL',
      maxBuffer: 65536,
    });
    diagnostics.display = result.error?.code === 'ENOENT' ? 'probe-unavailable'
      : result.error?.code === 'ETIMEDOUT' ? 'unresponsive'
        : result.status === 0 && /name of display:/u.test(result.stdout) ? 'responsive' : 'probe-failed';
  } else {
    diagnostics.display = 'not-checked';
  }
  return diagnostics;
};

export const probeBrowserHealth = async ({
  endpoint = '', previousCdpUrl = '', diagnostics = false, timeoutMs = 8000,
} = {}) => {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) {
    throw new Error('timeoutMs must be an integer from 1 to 30000');
  }
  const origin = resolveBrowserEndpoint(endpoint);
  if (previousCdpUrl) validateCdpUrl(previousCdpUrl);
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const protocolDeadline = startedAt + Math.min(5000, timeoutMs);
  let stage = 'http';
  let client;
  let cdpUrl = '';
  let result;
  try {
    const response = await fetch(`${origin}/json/version`, {
      signal: AbortSignal.timeout(Math.max(1, Math.min(2000, protocolDeadline - Date.now()))),
      redirect: 'error',
    });
    if (response.status !== 200) throw new Error(`CDP discovery returned HTTP ${response.status}`);
    const version = await response.json();
    if (!version || typeof version.webSocketDebuggerUrl !== 'string') {
      throw new Error('CDP discovery did not return a browser WebSocket address');
    }
    const websocket = new URL(validateCdpUrl(version.webSocketDebuggerUrl));
    const browser = new URL(origin);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(websocket.hostname) || websocket.port !== browser.port ||
      websocket.protocol !== (browser.protocol === 'https:' ? 'wss:' : 'ws:') ||
      !websocket.pathname.startsWith('/devtools/browser/') || websocket.username || websocket.password ||
      websocket.search || websocket.hash) {
      throw new Error('Discovered WebSocket does not belong to the requested browser endpoint');
    }
    cdpUrl = websocket.href;
    stage = 'protocol';
    client = new CdpClient(cdpUrl, undefined, { timeoutMs: Math.max(1, protocolDeadline - Date.now()) });
    await client.connect();
    const { targetInfos } = await client.call('Target.getTargets');
    if (!Array.isArray(targetInfos)) throw new Error('CDP did not return a valid target list');
    result = {
      ok: true, status: 'control-ready', stage, endpoint: origin, cdpUrl,
      addressChanged: Boolean(previousCdpUrl && previousCdpUrl !== cdpUrl),
      pageTargetIds: targetInfos.filter(target => target.type === 'page').map(target => target.targetId),
      nextAction: 'rebind-session-and-verify-business',
      businessVerified: false,
    };
  } catch (error) {
    result = {
      ok: false, status: 'blocked', stage, endpoint: origin,
      code: stage === 'http' ? 'CDP_DISCOVERY_FAILED' : error.code || 'CDP_PROTOCOL_FAILED',
      error: stage === 'http' ? 'CDP HTTP discovery failed or timed out'
        : 'CDP protocol probe failed or timed out',
      nextAction: 'stop-browser-operations', businessVerified: false,
    };
  } finally {
    client?.close();
  }
  if (diagnostics && !result.ok) {
    result.diagnostics = collectDiagnostics(deadline - Date.now());
    if (result.diagnostics.display === 'unresponsive') result.nextAction = 'escalate-display-unresponsive';
  }
  return { ...result, elapsedMs: Date.now() - startedAt };
};
