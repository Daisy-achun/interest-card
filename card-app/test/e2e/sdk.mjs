import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const executeFile = promisify(execFile);
const localRuntime = fileURLToPath(new URL('./runtime/pcsdk.mjs', import.meta.url));
const runtime = fs.existsSync(localRuntime) ? localRuntime : fileURLToPath(new URL('../../scripts/pcsdk.mjs', import.meta.url));
const { parseSteps } = await import(pathToFileURL(runtime).href);
const cases = [];
const failure = (code, message) => Object.assign(new Error(message), { code });
const normalize = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const evidenceCommands = new Set(['snapshot', 'screenshot', 'logs', 'inspect', 'close']);
export const SCREENSHOT_MODES = ['all', 'explicit', 'failure', 'none'];
export const captureAfterTest = (mode, status) =>
  mode === 'all' || (mode === 'failure' && status !== 'passed');

export function test(name, options, run) {
  if (typeof options === 'function') [run, options] = [options, {}];
  options ||= {};
  if (typeof name !== 'string' || !name.trim() || typeof run !== 'function' ||
      Object.keys(options).some(key => !['tags', 'writes'].includes(key)) ||
      !Array.isArray(options?.tags ?? []) || (options.tags ?? []).some(tag => typeof tag !== 'string') ||
      (options.writes !== undefined && typeof options.writes !== 'boolean')) {
    throw failure('INVALID_TEST', 'test(name, { tags?: string[], writes?: boolean }, async ({ page }) => {})');
  }
  if (cases.some(entry => entry.name === name)) throw failure('DUPLICATE_TEST', name);
  cases.push({ name, tags: options.tags || [], writes: options.writes === true, run });
}

export function takeTests() {
  return cases.splice(0);
}

export function redact(value) {
  return JSON.parse(JSON.stringify(value, (key, item) => {
    if (item instanceof RegExp) return item.toString();
    if (/token|authorization|cookie|secret|password|api[_-]?key|openid|open_id/iu.test(key)) return '***';
    if (item?.role === 'textbox' && 'value' in item) return { ...item, value: '***' };
    if (typeof item !== 'string') return item;
    return item.replace(/([?&](?:jwt_token|token|expired_at|key|authorization)=)[^&\s"']*/giu, '$1***')
      .replace(/\bBearer\s+[a-zA-Z0-9._~+/-]+=*/gu, 'Bearer ***')
      .replace(/\beyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\b/gu, '***');
  }));
}

async function invoke(args, cwd, timeout, { signal } = {}) {
  let output;
  let executionError;
  const execution = executeFile(process.execPath, [runtime, ...args], {
    cwd, timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
  });
  const abort = () => execution.child.kill('SIGKILL');
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  try {
    output = await execution;
  } catch (error) {
    if (error.killed || signal?.aborted) {
      if (execution.child.exitCode === null && execution.child.signalCode === null) {
        await new Promise(resolve => execution.child.once('close', resolve));
      }
      throw failure('CLI_TRANSPORT_UNKNOWN', 'CLI was cancelled without a confirmed outcome; inspect the session before any further action');
    }
    executionError = error;
    output = error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
  let receipt;
  try { receipt = JSON.parse(output.stdout); } catch {
    throw failure('CLI_TRANSPORT_UNKNOWN', 'CLI did not return a complete receipt; inspect the session before any further action');
  }
  if (!receipt || typeof receipt !== 'object' || typeof receipt.ok !== 'boolean') {
    throw failure('CLI_TRANSPORT_UNKNOWN', 'CLI returned no valid success/failure receipt');
  }
  if (executionError || receipt.ok === false) {
    throw Object.assign(failure(receipt.code || receipt.webgl?.code ||
      (receipt.webgl?.ok === false ? 'WEBGL_UNAVAILABLE' : 'PCSDK_FAILED'),
    receipt.error || receipt.webgl?.error || 'PCSDK command failed'), { receipt });
  }
  return receipt;
}

export class Page {
  constructor({ projectRoot, sessionFile, outputDir, timeoutMs = 10000, screenshots = 'none', transport = invoke }) {
    if (!SCREENSHOT_MODES.includes(screenshots)) throw failure('INVALID_ARGUMENTS', `screenshots: ${SCREENSHOT_MODES.join('|')}`);
    this.projectRoot = path.resolve(projectRoot);
    this.sessionFile = path.resolve(sessionFile);
    this.outputDir = path.resolve(outputDir);
    this.timeoutMs = timeoutMs;
    this.transport = transport;
    this.screenshotMode = screenshots;
    this.events = [];
    this.screenshots = [];
    this.visualRequests = [];
    this.assertions = 0;
    this.errors = [];
    this.failedOperation = null;
    this.uncertain = false;
    this.busy = false;
    this.captureIndex = 0;
    this.pending = new Set();
    this.controlInventory = new Map();
    this.ended = false;
    this.deadline = Infinity;
    this.abortController = new AbortController();
    this.activeCommand = null;
  }

  track(operation) {
    if (this.ended) {
      const rejected = Promise.reject(failure('TEST_ENDED', 'Test already ended; no further operation allowed'));
      rejected.catch(() => {});
      return rejected;
    }
    const promise = Promise.resolve().then(operation);
    this.pending.add(promise);
    promise.then(() => this.pending.delete(promise), error => {
      this.pending.delete(promise);
      if (!this.errors.includes(error)) this.errors.push(error);
    });
    return promise;
  }

  async finish() {
    const outstanding = [...this.pending];
    this.ended = true;
    await Promise.allSettled(outstanding);
    if (outstanding.length) throw failure('UNAWAITED_OPERATIONS', 'Test returned before SDK operations finished; await every operation');
    if (this.errors.length) throw this.errors[0];
  }

  async cancel() {
    this.ended = true;
    this.abortController.abort();
    await Promise.allSettled([...this.pending, this.activeCommand].filter(Boolean));
  }

  async command(command, inputs = [], { timeoutMs = this.timeoutMs, flags = [] } = {}) {
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) throw failure('TEST_TIMEOUT', 'Test deadline exceeded; no more commands dispatched');
    timeoutMs = Math.min(timeoutMs, remaining);
    if (this.busy) throw failure('CONCURRENT_ACTIONS', 'Await each PCSDK operation; one session cannot run parallel commands');
    if (this.uncertain && !['snapshot', 'screenshot', 'logs', 'inspect'].includes(command)) {
      throw failure('ACTION_RESULT_UNKNOWN', `Inspect and reconcile ${this.sessionFile} before continuing; no automatic replay`);
    }
    if (this.failedOperation && !evidenceCommands.has(command)) {
      throw failure('PRIOR_OPERATION_FAILED',
        `A previous SDK command or assertion failed (${this.failedOperation.code || 'UNKNOWN'}); only snapshot, logs, inspect, screenshot or close may follow for evidence and cleanup`);
    }
    this.busy = true;
    const startedAt = new Date().toISOString();
    const operated = ['click', 'follow', 'fill', 'tap'].includes(command) && this.latest
      ? this.controlInventory.get(JSON.stringify([this.latest.scope, this.latest.route, inputs[0]])) : null;
    try {
      this.activeCommand = this.transport([command, ...inputs, ...flags,
        '--project-root', this.projectRoot, '--session-file', this.sessionFile,
        '--timeout-ms', String(timeoutMs)], this.projectRoot, Math.min(remaining, Math.max(180000, timeoutMs * 4)),
      { signal: this.abortController.signal });
      const receipt = await this.activeCommand;
      this.latest = receipt.scope && Array.isArray(receipt.controls) ? receipt : this.latest;
      for (const control of receipt.controls || []) {
        const key = JSON.stringify([receipt.scope, receipt.route, control.id]);
        if (!this.controlInventory.has(key)) this.controlInventory.set(key, {
          scope: receipt.scope, route: receipt.route, id: control.id, role: control.role, label: control.label,
          operated: false,
        });
      }
      if (operated) operated.operated = true;
      this.events.push(redact({ command, startedAt, durationMs: Date.now() - Date.parse(startedAt),
        ...(['click', 'follow', 'fill', 'tap'].includes(command) ? { target: inputs[0] } : {}), receipt }));
      return receipt;
    } catch (error) {
      this.uncertain ||= ['ACTION_RESULT_UNKNOWN', 'CLI_TRANSPORT_UNKNOWN', 'SESSION_BUSY'].includes(error.code) ||
        (error.receipt?.phase === 'action' && !['TARGET_DISABLED', 'ACTION_FAILED'].includes(error.code));
      this.failedOperation ||= error;
      this.errors.push(error);
      this.events.push(redact({ command, startedAt, durationMs: Date.now() - Date.parse(startedAt),
        error: { code: error.code, message: error.message, receipt: error.receipt } }));
      throw error;
    } finally {
      this.activeCommand = null;
      this.busy = false;
    }
  }

  async checkpoint(name = 'checkpoint', options = {}) {
    const screenshot = options.screenshot ?? this.screenshotMode === 'all';
    if (typeof name !== 'string' || !name.trim() || typeof screenshot !== 'boolean') {
      throw failure('INVALID_ARGUMENTS', 'checkpoint requires a name and optional screenshot boolean');
    }
    if (Object.hasOwn(options, 'screenshot') && screenshot) {
      this.visualRequests.push({ type: 'checkpoint', name: name.trim() });
    }
    const event = { checkpoint: name, timestamp: new Date().toISOString(),
      scope: this.latest?.scope, route: this.latest?.route };
    this.events.push(event);
    const request = Object.hasOwn(options, 'screenshot') && screenshot ? this.visualRequests.at(-1) : undefined;
    const image = screenshot ? await this.capture(name, undefined, request) : null;
    event.screenshot = image?.path || null;
    return image || { name, ...event };
  }

  async screenshot(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options) ||
        Object.keys(options).some(key => !['path', 'fullPage', 'type'].includes(key)) ||
        (options.fullPage !== undefined && options.fullPage !== false) ||
        (options.type !== undefined && options.type !== 'png') ||
        (options.path !== undefined && (typeof options.path !== 'string' || !options.path.endsWith('.png')))) {
      throw failure('INVALID_ARGUMENTS', 'screenshot supports path, type:png and fullPage:false only');
    }
    this.visualRequests.push({ type: 'screenshot', path: options.path || null });
    const image = await this.capture('screenshot', options.path, this.visualRequests.at(-1));
    return image ? fs.readFileSync(image.path) : null;
  }

  nextScreenshotPath(name) {
    let target;
    do {
      const filename = `${String(++this.captureIndex).padStart(3, '0')}-${name.replace(/[^a-zA-Z0-9_-]/gu, '-').slice(0, 60) || 'state'}.png`;
      target = path.join(this.outputDir, filename);
    } while (fs.lstatSync(target, { throwIfNoEntry: false }));
    return target;
  }

  async capture(name, outputPath, visualRequest) {
    if (this.screenshotMode === 'none') return null;
    const target = outputPath === undefined ? this.nextScreenshotPath(name) : path.resolve(this.outputDir, outputPath);
    if (!target.startsWith(`${this.outputDir}${path.sep}`)) {
      throw failure('INVALID_ARGUMENTS', 'Screenshot path must stay inside this test output directory');
    }
    for (let ancestor = target; ancestor !== this.outputDir; ancestor = path.dirname(ancestor)) {
      if (fs.lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw failure('INVALID_ARGUMENTS', 'Screenshot path must not contain symlinks');
      }
    }
    if (fs.existsSync(target)) throw failure('SCREENSHOT_EXISTS', 'Choose a new screenshot path; existing evidence is not overwritten');
    await this.command('screenshot', [target]);
    const entry = { name, path: target, scope: this.latest?.scope, route: this.latest?.route, review: 'pending' };
    if (visualRequest) entry.visualRequest = visualRequest;
    this.screenshots.push(entry);
    return entry;
  }

  async observed(command, inputs, options) {
    if (this.screenshotMode !== 'all') return this.command(command, inputs, options);
    const target = this.nextScreenshotPath(command);
    const result = await this.command(command, inputs, { ...options,
      flags: [...(options?.flags || []), '--screenshot', target] });
    this.screenshots.push({ name: command, path: target, scope: result.scope, route: result.route, review: 'pending' });
    return result;
  }

  async open(surface = 'feed', { readyText, timeoutMs = 60000, previewScene } = {}) {
    if (previewScene !== undefined && !['feed', 'post'].includes(previewScene)) {
      throw failure('INVALID_ARGUMENTS', 'previewScene accepts feed or post');
    }
    const flags = previewScene === undefined ? [] : ['--preview-scene', previewScene];
    if (readyText === undefined) return this.observed('open', [surface], { timeoutMs, flags });
    if (typeof readyText !== 'string' || !normalize(readyText)) throw failure('INVALID_ARGUMENTS', 'readyText must be non-empty business text');
    const deadline = Date.now() + timeoutMs;
    const opened = await this.command('open', [surface], { timeoutMs, flags });
    if (normalize(opened.text).includes(normalize(readyText))) {
      if (this.screenshotMode === 'all') await this.capture('open-ready');
      return opened;
    }
    return this.observed('wait', [readyText], { timeoutMs: Math.max(1, deadline - Date.now()) });
  }
  async checkWebgl() {
    const receipt = await this.command('doctor', [], { timeoutMs: 30000 });
    if (receipt.webgl?.available !== true) {
      const error = failure('WEBGL_NOT_VERIFIED', 'No verified WebGL context; inspect project detection and browser setup before testing rendering');
      this.failedOperation ||= error;
      this.errors.push(error);
      throw error;
    }
    return receipt.webgl;
  }
  snapshot() { return this.command('snapshot', [], { flags: ['--limit', '100'] }); }
  logs({ since, level, limit, clear = false } = {}) {
    if ((since !== undefined && typeof since !== 'string') ||
        (level !== undefined && !['all', 'warning', 'error'].includes(level)) ||
        (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) ||
        typeof clear !== 'boolean') {
      throw failure('INVALID_ARGUMENTS', 'logs requires a string cursor, all|warning|error, limit 1..100 and boolean clear');
    }
    return this.command('logs', [], { flags: [
      ...(since === undefined ? [] : ['--since', since]),
      ...(level === undefined ? [] : ['--level', level]),
      ...(limit === undefined ? [] : ['--limit', String(limit)]),
      ...(clear ? ['--clear'] : []),
    ] });
  }
  network(steps = [], { durationMs = 1000, urlIncludes = '/api/', timeoutMs = this.timeoutMs } = {}) {
    if (!Array.isArray(steps) || !Number.isInteger(durationMs) || durationMs < 1 || durationMs > 60000 ||
        typeof urlIncludes !== 'string' || !urlIncludes.trim() ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
      throw failure('INVALID_ARGUMENTS', 'network requires a steps array, durationMs 1..60000, URL substring and timeoutMs 1..120000');
    }
    const parsed = steps.length ? parseSteps('run', [JSON.stringify(steps)]) : [];
    return this.command('network', parsed.length ? [JSON.stringify(parsed)] : [], {
      timeoutMs, flags: ['--duration-ms', String(durationMs), '--url-includes', urlIncludes],
    });
  }
  inspect(selectors) { return this.command('inspect', [JSON.stringify(selectors)]); }
  close() { return this.command('close'); }
  scroll(direction, distance) { return this.observed('scroll', [direction, ...(distance === undefined ? [] : [String(distance)])]); }
  async run(steps) {
    const parsed = parseSteps('run', [JSON.stringify(steps)]);
    if (this.screenshotMode !== 'all') {
      const receipt = await this.command('run', [JSON.stringify(parsed)]);
      return receipt.steps || [];
    }
    const results = [];
    for (const step of parsed) {
      const receipt = await this.observed('run', [JSON.stringify([step])]);
      results.push(...(receipt.steps || []).map(result => ({ ...result, step: results.length + 1 })));
    }
    return results;
  }
  async waitForText(text, { absent = false, timeoutMs = this.timeoutMs } = {}) {
    if (typeof text !== 'string' || !normalize(text)) {
      throw failure('INVALID_ARGUMENTS',
        'waitForText accepts one non-empty string; use waitForAnyText([...]) or expect(page).toContainAnyText([...]) for alternatives');
    }
    return this.observed('wait', [text], { timeoutMs, flags: absent ? ['--absent'] : [] });
  }
  async waitForAnyText(texts, { timeoutMs = this.timeoutMs } = {}) {
    if (!Array.isArray(texts) || !texts.length ||
        texts.some(text => typeof text !== 'string' || !normalize(text))) {
      throw failure('INVALID_ARGUMENTS', 'waitForAnyText requires a non-empty string array');
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
      throw failure('INVALID_ARGUMENTS', 'timeoutMs must be an integer from 1 to 120000');
    }
    const expected = [...new Set(texts.map(normalize))];
    const startedAt = new Date().toISOString();
    const deadline = Date.now() + timeoutMs;
    let latest;
    do {
      latest = await this.command('snapshot', [], { timeoutMs: Math.max(1, deadline - Date.now()) });
      const actual = normalize(latest.text);
      const matchedText = expected.find(text => actual.includes(text));
      if (matchedText) {
        this.events.push({ command: 'waitForAnyText', startedAt, durationMs: Date.now() - Date.parse(startedAt),
          receipt: { matchedText, scope: latest.scope, route: latest.route } });
        return { ...latest, matchedText };
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(150, Math.max(0, deadline - Date.now()))));
    } while (Date.now() < deadline);
    const receipt = {
      condition: { anyText: expected },
      observation: latest ? {
        scope: latest.scope, route: latest.route, text: String(latest.text || '').slice(0, 600),
        controls: latest.controls?.slice(0, 12),
      } : undefined,
    };
    const error = Object.assign(
      failure('PREVIEW_WAIT_TIMEOUT', `Expected one of: ${expected.join(' | ')}`),
      { receipt },
    );
    this.failedOperation ||= error;
    this.errors.push(error);
    this.events.push(redact({ command: 'waitForAnyText', startedAt,
      durationMs: Date.now() - Date.parse(startedAt),
      error: { code: error.code, message: error.message, receipt } }));
    throw error;
  }
  getByRole(role, { name, exact = true } = {}) { return new Locator(this, { role, name, exact }); }
  getByText(text, { exact = true } = {}) { return new Locator(this, { text, exact }); }
  getByControlLabel(name, { exact = true } = {}) { return new Locator(this, { name, exact }); }
  getByTestId(testId) { return new Locator(this, { testId }); }
  locator(target) { return new Locator(this, { target }); }
  follow(target) { return this.locator(target).follow(); }

  async controls({ timeoutMs = this.timeoutMs } = {}) {
    const deadline = Date.now() + timeoutMs;
    const first = await this.command('snapshot', [], { timeoutMs, flags: ['--limit', '100'] });
    const controls = [...first.controls];
    let current = first;
    while (current.nextOffset !== undefined) {
      if (controls.length >= 1000) throw failure('TOO_MANY_CONTROLS', 'Narrow the test to a smaller page state');
      if (Date.now() >= deadline) throw failure('ASSERTION_FAILED', 'Control discovery deadline exceeded');
      const offset = current.nextOffset;
      if (!Number.isInteger(offset) || offset !== controls.length) throw failure('INCOMPLETE_CONTROLS', 'Invalid pagination; controls were not fully discovered');
      current = await this.command('snapshot', [], { timeoutMs: Math.max(1, deadline - Date.now()),
        flags: ['--limit', '100', '--offset', String(offset)] });
      if (current.route !== first.route || current.text !== first.text || current.totalControls !== first.totalControls) {
        throw failure('PAGE_CHANGED', 'Page changed during control discovery; observe again without replaying writes');
      }
      controls.push(...current.controls);
    }
    if (controls.length !== first.totalControls || new Set(controls.map(control => control.id)).size !== controls.length) {
      throw failure('INCOMPLETE_CONTROLS', 'Control pages were incomplete or overlapping; no action dispatched');
    }
    return controls;
  }
}

export class Locator {
  constructor(page, query, index) { this.page = page; this.query = query; this.index = index; }
  nth(index) {
    if (!Number.isInteger(index) || index < 0) throw failure('INVALID_ARGUMENTS', 'nth requires a non-negative integer');
    return new Locator(this.page, this.query, index);
  }
  async resolve(options) {
    const { role, name, target, text, testId, exact = true } = this.query;
    if (typeof exact !== 'boolean' || Object.entries(this.query).some(([key, value]) =>
      key !== 'exact' && !(['name', 'text'].includes(key) && value instanceof RegExp) &&
      !(key === 'name' && value === undefined && typeof role === 'string') &&
      (typeof value !== 'string' || !normalize(value)))) {
      throw failure('INVALID_ARGUMENTS', 'Locator requires a non-empty role, label, ref or test ID; name/text also accept RegExp');
    }
    let controls;
    try {
      controls = await this.page.controls(options);
    } catch (error) {
      const latest = this.page.latest;
      error.receipt ||= {};
      error.receipt.phase ||= 'resolve-locator';
      error.receipt.condition ||= { locator: this.query };
      error.receipt.observation ||= latest ? {
        scope: latest.scope,
        route: latest.route,
        text: String(latest.text || '').slice(0, 600),
        controls: latest.controls?.slice(0, 12),
        totalControls: latest.totalControls,
      } : undefined;
      throw error;
    }
    const matchesLabel = (actual, expected) => expected instanceof RegExp
      ? new RegExp(expected.source, expected.flags).test(normalize(actual))
      : exact ? normalize(actual) === normalize(expected) : normalize(actual).includes(normalize(expected));
    const matches = controls.filter(control => (!role || control.role === role) &&
      (name === undefined || matchesLabel(control.label, name)) &&
      (target === undefined || (target.startsWith('@') ? control.id === target : normalize(control.label) === normalize(target))) &&
      (testId === undefined || control.testId === testId) &&
      (text === undefined || matchesLabel(control.label, text)));
    const selected = this.index === undefined ? matches : matches.slice(this.index, this.index + 1);
    if (selected.length !== 1) {
      const query = { ...this.query, ...(this.index === undefined ? {} : { index: this.index }) };
      const latest = this.page.latest;
      const receipt = {
        condition: { locator: query },
        observation: latest ? {
          scope: latest.scope,
          route: latest.route,
          text: String(latest.text || '').slice(0, 600),
          controls: controls.slice(0, 12),
          totalControls: controls.length,
        } : undefined,
      };
      throw Object.assign(failure(selected.length ? 'AMBIGUOUS_TARGET' : 'TARGET_NOT_FOUND',
        `Control matches: ${selected.length}; inspect observation.controls labels, use exact:false for an intentional partial name, or nth for a known duplicate; no action dispatched`),
      { receipt });
    }
    return selected[0];
  }
  async action(command, values = [], { timeoutMs = this.page.timeoutMs } = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw failure('INVALID_ARGUMENTS', 'timeoutMs: 1..120000');
    const deadline = Date.now() + timeoutMs;
    let control;
    while (!control) {
      try {
        control = await this.resolve({ timeoutMs: Math.max(1, deadline - Date.now()) });
        if (control.disabled || (command === 'fill' && control.readonly)) {
          const readonly = !control.disabled;
          control = null;
          throw failure(readonly ? 'TARGET_READONLY' : 'TARGET_DISABLED', 'Target did not become editable/enabled; no action dispatched');
        }
      } catch (error) {
        if (!['TARGET_NOT_FOUND', 'TARGET_DISABLED', 'TARGET_READONLY'].includes(error.code) ||
            (error.code === 'TARGET_NOT_FOUND' && this.query.target?.startsWith('@')) || Date.now() >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, Math.min(150, Math.max(0, deadline - Date.now()))));
      }
    }
    return this.page.observed(command, [control.id, ...values], { timeoutMs: Math.max(1, deadline - Date.now()) });
  }
  click(options) { return this.action('click', [], options); }
  fill(value, options) { return this.action('fill', [value], options); }
  follow(options) { return this.action('follow', [], options); }
  tap(x, y, options) { return this.action('tap', [String(x), String(y)], options); }
}

export function expect(subject) {
  const page = subject instanceof Page ? subject : subject.page;
  const check = async (description, probe, { timeoutMs = page.timeoutMs } = {}) => {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
      throw failure('INVALID_ARGUMENTS', 'timeoutMs must be an integer from 1 to 120000');
    }
    const deadline = Date.now() + timeoutMs;
    try {
      do {
        let matched = false;
        try { matched = await probe(Math.max(1, deadline - Date.now())); } catch (error) {
          if (error.code !== 'TARGET_NOT_FOUND') throw error;
        }
        if (matched) {
          page.assertions++;
          page.events.push({ assertion: description, status: 'passed' });
          return;
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(150, Math.max(0, deadline - Date.now()))));
      } while (Date.now() < deadline);
      throw failure('ASSERTION_FAILED', description);
    } catch (error) {
      page.failedOperation ||= error;
      page.errors.push(error);
      throw error;
    }
  };
  const contains = async (text, absent, options) => {
    try {
      await page.waitForText(text, { ...options, absent });
      page.assertions++;
      page.events.push({ assertion: absent ? 'text absent' : 'text present', status: 'passed' });
    } catch (error) {
      page.failedOperation ||= error;
      if (!page.errors.includes(error)) page.errors.push(error);
      throw error;
    }
  };
  const nonempty = text => {
    if (typeof text !== 'string' || !normalize(text)) throw failure('INVALID_ARGUMENTS', 'Expected text must not be empty');
    return text;
  };
  const scopedText = (text, absent, options) => {
    nonempty(text);
    return subject instanceof Page ? contains(text, absent, options)
      : check(absent ? 'control does not contain text' : 'control contains expected text',
        async timeoutMs => normalize((await subject.resolve({ timeoutMs })).label).includes(normalize(text)) !== absent, options);
  };
  const anyText = async (texts, options) => {
    if (!(subject instanceof Page) || !Array.isArray(texts) || !texts.length ||
        texts.some(text => typeof text !== 'string' || !normalize(text))) {
      throw failure('INVALID_ARGUMENTS', 'toContainAnyText requires page and a non-empty string array');
    }
    const expected = [...new Set(texts.map(normalize))];
    const description = `page contains one of: ${expected.join(' | ')}`;
    try {
      await page.waitForAnyText(expected, options);
      page.assertions++;
      page.events.push({ assertion: description, status: 'passed' });
    } catch (error) {
      const reported = error.code === 'PREVIEW_WAIT_TIMEOUT'
        ? Object.assign(failure('ASSERTION_FAILED', description), { receipt: error.receipt })
        : error;
      if (page.failedOperation === error) page.failedOperation = reported;
      const waitErrorIndex = page.errors.indexOf(error);
      if (reported !== error && waitErrorIndex !== -1) page.errors.splice(waitErrorIndex, 1);
      page.failedOperation ||= reported;
      if (!page.errors.includes(reported)) page.errors.push(reported);
      throw reported;
    }
  };
  const matchers = {
    toContainText: (text, options) => scopedText(text, false, options),
    toContainAnyText: (texts, options) => anyText(texts, options),
    not: { toContainText: (text, options) => scopedText(text, true, options) },
    toHaveRoute: (route, options) => check(`route equals ${nonempty(route)}`,
      async timeoutMs => (await page.command('snapshot', [], { timeoutMs })).route === route, options),
    toBeVisible: async options => {
      await check('control is visible', async timeoutMs => {
        try { return !(await subject.resolve({ timeoutMs })).offscreen; } catch (error) {
          if (error.code === 'TARGET_NOT_FOUND') return false;
          throw error;
        }
      }, options);
      if (subject.query?.text !== undefined) await page.checkpoint('text-visible');
    },
    toBeEnabled: options => check('control is enabled', async timeoutMs => !(await subject.resolve({ timeoutMs })).disabled, options),
    toHaveValue: (value, options) => check('input has expected value', async timeoutMs => {
      const control = await subject.resolve({ timeoutMs });
      return control.role === 'textbox' && control.value === value;
    }, options),
    toHaveText: (text, options) => check('control has expected text',
      async timeoutMs => normalize((await subject.resolve({ timeoutMs })).label) === normalize(nonempty(text)), options),
  };
  const tracked = entries => Object.fromEntries(Object.entries(entries).map(([name, matcher]) => [
    name, typeof matcher === 'function' ? (...args) => page.track(() => matcher(...args)) : tracked(matcher),
  ]));
  return tracked(matchers);
}

for (const name of ['open', 'checkWebgl', 'snapshot', 'logs', 'network', 'inspect', 'close', 'scroll', 'run', 'waitForText',
  'waitForAnyText', 'controls', 'checkpoint', 'screenshot']) {
  const original = Page.prototype[name];
  Page.prototype[name] = function (...args) { return this.track(() => original.apply(this, args)); };
}
for (const name of ['click', 'fill', 'follow', 'tap']) {
  const original = Locator.prototype[name];
  Locator.prototype[name] = function (...args) { return this.page.track(() => original.apply(this, args)); };
}
