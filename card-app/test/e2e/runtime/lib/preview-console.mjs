import { formatEntry, parseRelayLine } from './preview-console-collector.mjs';
import { redactLogLine } from './wait-dev-status.mjs';

const RANK = { error: 3, warn: 2, info: 1, log: 1, debug: 0 };

export const summarizeConsole = (collected, hostMessages = [], { level = 'all', limit = 40 } = {}) => {
  const minimum = level === 'error' ? 3 : level === 'warning' ? 2 : 0;
  const recovered = collected.length ? [] : hostMessages.map(message => parseRelayLine(message.text)).filter(Boolean);
  const logs = [...collected, ...recovered].map(formatEntry)
    .filter(entry => (RANK[entry.level] ?? 1) >= minimum)
    .map(({ level: severity, text, timestamp, source }) => ({
      level: severity, text: redactLogLine(text), timestamp, ...(source ? { source } : {}),
    }));
  return { logs: logs.slice(-limit), logsTruncated: logs.length > limit,
    ...(recovered.length ? { recoveredFromHost: recovered.length } : {}) };
};

export const consoleSnapshot = (buffer, { since = '', level = 'all', limit = 40 } = {}) => {
  let sequence = 0;
  if (since) {
    const separator = since.lastIndexOf(':');
    const epoch = since.slice(0, separator);
    sequence = Number(since.slice(separator + 1));
    if (separator < 1 || !Number.isSafeInteger(sequence) || sequence < 0) {
      throw Object.assign(new Error('Invalid console cursor'), { code: 'INVALID_ARGUMENTS' });
    }
    if (epoch !== buffer.epoch || sequence > buffer.sequence) {
      throw Object.assign(new Error('Console document changed; read logs without --since for the current page'),
        { code: 'LOG_CURSOR_STALE' });
    }
  }
  const minimum = level === 'error' ? 3 : level === 'warning' ? 2 : 0;
  const selected = (buffer.entries || []).filter(entry => entry.sequence > sequence && (RANK[entry.level] ?? 1) >= minimum);
  const page = selected.slice(0, limit);
  const hasMore = selected.length > page.length;
  const through = hasMore ? page.at(-1).sequence : buffer.sequence;
  const summary = summarizeConsole(page, [], { level, limit });
  const textLimit = 2000;
  return { ...summary, logs: summary.logs.map(entry => ({
    ...entry, text: entry.text.slice(0, textLimit), ...(entry.text.length > textLimit ? { textTruncated: true } : {}),
  })), logsTruncated: hasMore, hasMore,
    cursor: `${buffer.epoch}:${through}`, dropped: buffer.dropped || 0,
    ...(since && buffer.entries?.[0]?.sequence > sequence + 1 ? { gap: true } : {}),
    coverage: { since: buffer.armedAt, earlierLogsAvailable: false } };
};
