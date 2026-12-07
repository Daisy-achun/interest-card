import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

export const readJsonInput = (input, label) => {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error(`${label} is required; pass a JSON object or an existing JSON file`);
  }
  let source = input;
  if (!input.trimStart().startsWith('{') && !input.trimStart().startsWith('[')) {
    if (!fs.existsSync(input) || !fs.statSync(input).isFile()) {
      throw new Error(`${label}: JSON file does not exist; this argument is not an output path`);
    }
    source = fs.readFileSync(input, 'utf8');
  }
  let value;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error(`${label}: invalid JSON; use a JSON file to avoid shell escaping`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return value;
};

export const readSessionFile = (file, { allowClosed = false } = {}) => {
  if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw Object.assign(new Error('No session; run pcsdk open first'), { code: 'SESSION_NOT_OPEN' });
  }
  let session;
  try {
    session = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new Error('Invalid session JSON; use pcsdk open with a new --session');
  }
  if (session?.kind !== 'feed-preview-session' || typeof session.cdpUrl !== 'string' || !session.cdpUrl) {
    throw new Error('Invalid session; use pcsdk open with a new --session');
  }
  if (!allowClosed && (session.ok !== true || session.sessionOpen !== true || session.cleanupDeferred === true)) {
    throw Object.assign(new Error('Session is closed or blocked; run pcsdk open with a new --session'), { code: 'SESSION_NOT_OPEN' });
  }
  return session;
};

export const writeSessionFile = (file, session) => {
  const staged = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(staged, `${JSON.stringify(session)}\n`, { mode: 0o600, flag: 'wx' });
    fs.renameSync(staged, file);
  } finally {
    fs.rmSync(staged, { force: true });
  }
};

// Pulls `--name value` pairs (and boolean flags) out of argv; everything else stays positional in order.
// passUnknown keeps flags owned by the caller (and their values) in the positional list instead of rejecting them.
export const splitArgs = (args, valueFlags, booleanFlags = [], { passUnknown = false } = {}) => {
  const flags = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const [name, inline] = argument.startsWith('--') ? argument.split(/=(.*)/su) : [argument];
    if (booleanFlags.includes(name)) flags[name] = true;
    else if (valueFlags.includes(name)) {
      const value = inline ?? args[index += 1];
      if (value === undefined) throw Object.assign(new Error(`${name} requires a value; see --help`), { code: 'INVALID_ARGUMENTS' });
      flags[name] = value;
    } else if (argument.startsWith('--') && argument !== '--' && !passUnknown) {
      throw Object.assign(new Error(`Unknown option ${name}; see --help`), { code: 'INVALID_ARGUMENTS' });
    } else positional.push(argument);
  }
  return { flags, positional };
};
