import fs from 'node:fs';
import path from 'node:path';

export const CARD_APP_KEY = 'card-app';
export const DEFAULT_CARD_APP_ROOT = '/workspace/project/card-app';

class FatalDevStatusError extends Error {}

export const devStatusReady = status =>
  status?.ready === true && status.cardReady === true;

export const resolveRuntimeConversationId = (status, metaConversationId = '') => {
  const candidates = new Set((status?.recentLogs ?? []).flatMap(line =>
    [...String(line).matchAll(/\/aio_fe\/(conv_[A-Za-z0-9-]+(?:_ext)?)\/(?:preview|card_preview)/gu)]
      .map(match => match[1]),
  ));
  if (candidates.size > 1) return '';
  if (candidates.size === 1) return [...candidates][0];
  return /^conv_[A-Za-z0-9-]+(?:_ext)?$/u.test(metaConversationId) ? metaConversationId : '';
};

const isCardAppRoot = dir => path.basename(path.resolve(dir)) === CARD_APP_KEY;

export const resolveCardAppRoot = (startDir = process.cwd()) => {
  const resolved = path.resolve(startDir);
  if (isCardAppRoot(resolved)) return resolved;
  const candidates = [];
  let current = resolved;
  while (true) {
    if (isCardAppRoot(current)) return current;
    candidates.push(path.join(current, CARD_APP_KEY));
    candidates.push(path.join(current, 'project', CARD_APP_KEY));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  candidates.push(DEFAULT_CARD_APP_ROOT);
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) return path.resolve(candidate);
  }
  return DEFAULT_CARD_APP_ROOT;
};

export const resolveDevStatusTarget = (projectRoot = process.cwd()) => {
  const resolvedRoot = resolveCardAppRoot(projectRoot);
  const url = new URL('http://127.0.0.1:7983/dev/status');
  url.searchParams.set('projectKey', CARD_APP_KEY);
  return { url, projectKey: CARD_APP_KEY, projectRoot: resolvedRoot };
};

// Template servers log x-dy-delegatetoken/openid values; receipts mask them and keep the last lines.
const SECRET_LOG_VALUE = /((?:token|secret|authorization|cookie|openid)[\w-]*\\?["']?\s*[:=]\s*\\?["']?)(?:Bearer\s+)?[^"'\\\s,;&}]+/giu;
export const redactLogLine = line => String(line).replace(SECRET_LOG_VALUE, '$1***');

const compactStatus = status => status && {
  ...status, recentLogs: (status.recentLogs ?? []).slice(-8).map(redactLogLine),
};

const statusEvidence = (latest, lastError) => JSON.stringify({
  ready: latest?.ready, cardReady: latest?.cardReady, scriptRunning: latest?.scriptRunning,
  workspacePath: latest?.workspacePath, recentLogs: compactStatus(latest)?.recentLogs, lastError,
});

export const waitDevStatus = async ({
  projectRoot = process.cwd(), timeoutMs = 120000, intervalMs = 1000,
  onStatus = () => {}, fetchStatus = fetch,
} = {}) => {
  const { url, projectKey, projectRoot: resolvedRoot } = resolveDevStatusTarget(projectRoot);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) {
    throw new Error('timeoutMs must be an integer from 1 to 300000');
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 10000) {
    throw new Error('intervalMs must be an integer from 1 to 10000');
  }
  const startedAt = Date.now();
  let latest;
  let lastError = '';
  let polls = 0;
  let stoppedPolls = 0;
  while (Date.now() - startedAt < timeoutMs) {
    polls += 1;
    try {
      const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt));
      const response = await fetchStatus(url, { signal: AbortSignal.timeout(Math.min(5000, remainingMs)) });
      if (!response.ok) {
        let detail = '';
        try { detail = String(await response.text()).slice(0, 200); } catch {}
        const message = `dev/status HTTP ${response.status}${detail ? `: ${detail}` : ''}`;
        if (response.status === 400 || response.status === 404) throw new FatalDevStatusError(message);
        throw new Error(message);
      }
      latest = await response.json();
      if (typeof latest.ready !== 'boolean') throw new Error('dev/status response is missing boolean ready');
      lastError = '';
      onStatus({
        event: 'dev-status', projectKey, projectRoot: resolvedRoot,
        polls, elapsedMs: Date.now() - startedAt, ...compactStatus(latest),
      });
      if (devStatusReady(latest)) {
        let metaConversationId = '';
        try {
          metaConversationId = JSON.parse(fs.readFileSync('/opt/gem/ai_coding_app/.meta/ai_coding_app_meta.json', 'utf8')).conversation_id;
        } catch {}
        return {
          ok: true, polls, elapsedMs: Date.now() - startedAt, projectKey, projectRoot: resolvedRoot,
          status: compactStatus(latest), runtimeConversationId: resolveRuntimeConversationId(latest, metaConversationId),
        };
      }
      if (latest.scriptRunning === false) {
        stoppedPolls += 1;
        if (stoppedPolls >= 3) {
          throw new FatalDevStatusError(
            `dev/status scriptRunning=false; start once with: cd ${resolvedRoot} && pnpm dev; ${statusEvidence(latest, lastError)}`,
          );
        }
      } else {
        stoppedPolls = 0;
      }
    } catch (error) {
      if (error instanceof FatalDevStatusError) throw error;
      lastError = error.message;
      onStatus({ event: 'dev-status-error', polls, error: lastError });
    }
    const remainingMs = timeoutMs - (Date.now() - startedAt);
    if (remainingMs > 0) await new Promise(resolve => setTimeout(resolve, Math.min(intervalMs, remainingMs)));
  }
  throw new Error(`dev/status timed out after ${polls} polls; ${statusEvidence(latest, lastError)}`);
};
