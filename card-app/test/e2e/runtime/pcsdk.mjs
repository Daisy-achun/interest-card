#!/usr/bin/env node
':' //; exec node "$0" "$@"
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readSessionFile, splitArgs, writeSessionFile } from './lib/cli-input.mjs';
import { samePreviewPage } from './lib/cdp-client.mjs';
import { inspectPreviewState, normalizeLayoutSelectors } from './lib/inspect-preview-state.mjs';
import { runPreviewFrameAction } from './lib/preview-frame-action.mjs';
import { boundPage, openPreview, closeSession, doctor } from './lib/session.mjs';
import { collectorExpression, readCollectorExpression } from './lib/preview-console-collector.mjs';
import { consoleSnapshot } from './lib/preview-console.mjs';
import { tracePreviewConsole } from './lib/preview-console-trace.mjs';
import { observePreviewNetwork } from './lib/observe-preview-network.mjs';
import { redactLogLine, resolveCardAppRoot } from './lib/wait-dev-status.mjs';
import { followLanding } from './lib/navigation.mjs';

const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 12);
const fail = (code, message) => Object.assign(new Error(message), { code });
export const HELP = `PCSDK preview CLI (Node >= 22, run inside the project sandbox)
  pcsdk.mjs open [feed|landing]       Open current project; returns business snapshot
  pcsdk.mjs snapshot                 Text + short IDs; no raw DOM/frame traversal
  pcsdk.mjs click <@id|text>          Dispatch once, then return fresh snapshot
  pcsdk.mjs tap <canvas @id> <x> <y> Touch a Canvas at relative coordinates (0 <= x,y < 1)
  pcsdk.mjs follow <@id|text>         Click card CTA, verify bridge/navigation, inspect landing
  pcsdk.mjs fill <@id|text> <value>   Fill and read back; password values redacted
  pcsdk.mjs scroll <down|up|top|bottom> [@id|pixels]  Scroll page or observed scroll container
  pcsdk.mjs wait <text> [--absent]   Wait for business text to appear or disappear
  pcsdk.mjs run <steps.json|JSON>     Sequential batch; only final snapshot returned
  pcsdk.mjs screenshot [output.png]  Capture current owned tab (not visual verification)
  pcsdk.mjs logs                     Current preview console, next 40 entries
  pcsdk.mjs logs --trace             Detailed frame console during --duration-ms
  pcsdk.mjs inspect <CSS|selectors JSON>  Read-only layout evidence, at most 10 selectors
  pcsdk.mjs network [steps.json|JSON] Observe real requests, optionally run a batch
  pcsdk.mjs doctor                   Check browser control and project WebGL
  pcsdk.mjs reconcile <applied|not-applied>  Recheck latest snapshot after unknown write
  pcsdk.mjs close                    Close only the owned preview
Options: --session NAME (default main), --session-file PATH,
  --project-root PATH, --timeout-ms 10000, --screenshot PATH (after action/batch),
  open --preview-scene feed|post (default feed; post is a personal-page work),
  --text FILTER, --offset 0, --limit 40 (snapshot selection; omitted controls stay discoverable).
  --duration-ms 3000, --url-includes /api/ (network); --trace (logs).
  logs --since CURSOR --level all|warning|error --clear (clear after reading).
  doctor automatically enables WebGL for WebGL projects and may restart the managed browser only when idle.
Batch: [{"op":"fill","target":"昵称","value":"测试"},{"op":"click","target":"开始","expect":"第 1 题"}]
Batch ops: click, follow, fill, tap (target, x, y), scroll (direction, target?, distance?), wait (text, absent?). Max 30 steps.
IDs use @e1, @e2: surviving DOM nodes keep refs across snapshots; stale/ambiguous targets fail before dispatch.
Nodes without a document/backend identity are snapshot-scoped. Replaced nodes never fall back by name.
Use text for later batch pages. Control evidence describes discovery, not business success.
open switches an existing owned session; it does not imply a successful card-to-landing CTA.
Only proven pre-dispatch readiness is retried; never replay dispatched/unknown writes.
No automatic service restarts, installs, publishing, or arbitrary JavaScript.
ok/action outcome only confirms execution; expect/wait confirms visible text, not server-side success.
`;

export const parseCommand = (args, cwd = process.cwd()) => {
  if (args.some(argument => argument === '--timeout' || argument.startsWith('--timeout='))) {
    throw fail('INVALID_ARGUMENTS', 'Use --timeout-ms, for example: wait "结束" --timeout-ms 60000');
  }
  const { flags, positional } = splitArgs(args, [
    '--session', '--session-file', '--project-root', '--timeout-ms', '--screenshot', '--text', '--offset', '--limit',
    '--duration-ms', '--url-includes', '--since', '--level', '--preview-scene',
  ], ['--trace', '--enable-webgl', '--clear', '--absent']);
  const [command = 'snapshot', ...inputs] = positional;
  const arity = { open: [0, 1], snapshot: [0, 0], click: [1, 1], tap: [3, 3], follow: [1, 1], fill: [2, 2], scroll: [1, 2],
    wait: [1, 1], run: [1, 1], screenshot: [0, 1], logs: [0, 0], reconcile: [1, 1], close: [0, 0],
    doctor: [0, 0], inspect: [1, 1], network: [0, 1] };
  if (!arity[command] || inputs.length < arity[command][0] || inputs.length > arity[command][1]) {
    throw fail('INVALID_ARGUMENTS', `Invalid ${command} arguments; see --help`);
  }
  const projectRoot = path.resolve(flags['--project-root'] || cwd);
  const cardRoot = resolveCardAppRoot(projectRoot);
  const sessionRoot = fs.existsSync(path.join(cardRoot, 'package.json')) ? fs.realpathSync(cardRoot) : projectRoot;
  const sessionName = flags['--session'] || 'main';
  if (!/^[a-zA-Z0-9_-]{1,60}$/u.test(sessionName)) throw fail('INVALID_ARGUMENTS', 'Invalid session name');
  const sessionFile = path.resolve(flags['--session-file'] ||
    path.join(os.tmpdir(), `pcsdk-${hash(sessionRoot)}-${sessionName}`, 'session.json'));
  const timeoutMs = Number(flags['--timeout-ms'] ?? (command === 'open' ? 60000 : 10000));
  const durationMs = Number(flags['--duration-ms'] ?? 3000);
  const offset = Number(flags['--offset'] ?? 0);
  const limit = Number(flags['--limit'] ?? 40);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000 ||
      !Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(durationMs) || durationMs < 1 || durationMs > 60000) {
    throw fail('INVALID_ARGUMENTS', 'timeout-ms: 1..120000; offset: >=0; limit: 1..100');
  }
  if ((flags['--trace'] && command !== 'logs') || (flags['--enable-webgl'] && command !== 'doctor')) {
    throw fail('INVALID_ARGUMENTS', '--trace requires logs; --enable-webgl requires doctor');
  }
  if (['--since', '--level', '--clear'].some(flag => flags[flag] !== undefined) && command !== 'logs') {
    throw fail('INVALID_ARGUMENTS', '--since, --level and --clear require logs');
  }
  if (flags['--absent'] && command !== 'wait') throw fail('INVALID_ARGUMENTS', '--absent requires wait');
  if (flags['--url-includes'] !== undefined && command !== 'network') {
    throw fail('INVALID_ARGUMENTS', '--url-includes requires network');
  }
  if (flags['--duration-ms'] !== undefined && command !== 'network' && !(command === 'logs' && flags['--trace'])) {
    throw fail('INVALID_ARGUMENTS', '--duration-ms requires network or logs --trace');
  }
  if (!['all', 'warning', 'error'].includes(flags['--level'] || 'all') ||
      (flags['--trace'] && ['--since', '--level', '--clear'].some(flag => flags[flag] !== undefined))) {
    throw fail('INVALID_ARGUMENTS', 'logs --level accepts all, warning or error; trace does not accept buffer options');
  }
  if (command === 'open' && !['feed', 'landing'].includes(inputs[0] || 'feed')) {
    throw fail('INVALID_ARGUMENTS', 'open accepts feed or landing');
  }
  const previewSceneExplicit = flags['--preview-scene'] !== undefined;
  const previewScene = flags['--preview-scene'] || 'feed';
  if (!['feed', 'post'].includes(previewScene) || (flags['--preview-scene'] !== undefined && command !== 'open')) {
    throw fail('INVALID_ARGUMENTS', '--preview-scene requires open and accepts feed or post');
  }
  if (command === 'reconcile' && !['applied', 'not-applied'].includes(inputs[0])) {
    throw fail('INVALID_ARGUMENTS', 'reconcile accepts applied or not-applied');
  }
  const screenshot = flags['--screenshot'] || (command === 'screenshot'
    ? inputs[0] || path.join(path.dirname(sessionFile), `${Date.now()}.png`) : '');
  if (screenshot && !screenshot.endsWith('.png')) throw fail('INVALID_ARGUMENTS', 'Screenshot path must end with .png');
  return { command, inputs, sessionFile, projectRoot, timeoutMs, offset, limit, durationMs,
    trace: Boolean(flags['--trace']), enableWebgl: Boolean(flags['--enable-webgl']), absent: Boolean(flags['--absent']),
    since: flags['--since'] || '', level: flags['--level'] || 'all', clear: Boolean(flags['--clear']),
    previewScene, previewSceneExplicit,
    urlIncludes: flags['--url-includes'] || '/api/',
    text: flags['--text'] || '', screenshot: screenshot ? path.resolve(screenshot) : '' };
};

export const parseSteps = (command, inputs) => {
  let steps;
  if (command === 'run') {
    try {
      const raw = inputs[0].trim().startsWith('[') ? inputs[0] : fs.readFileSync(inputs[0], 'utf8');
      steps = JSON.parse(raw);
    } catch {
      throw fail('INVALID_ARGUMENTS', 'Batch requires valid JSON or an existing JSON file; no steps were dispatched');
    }
  } else if (command === 'fill') steps = [{ op: command, target: inputs[0], value: inputs[1] }];
  else if (command === 'tap') steps = [{ op: command, target: inputs[0], x: Number(inputs[1]), y: Number(inputs[2]) }];
  else if (command === 'scroll') steps = [{ op: command, direction: inputs[0],
    ...(inputs[1] !== undefined && /^[+-]?\d+(?:\.\d+)?$/u.test(inputs[1])
      ? { distance: Number(inputs[1]) } : inputs[1] !== undefined ? { target: inputs[1] } : {}) }];
  else if (command === 'wait') steps = [{ op: command, text: inputs[0] }];
  else if (command === 'click' || command === 'follow') steps = [{ op: command, target: inputs[0] }];
  else return [];
  if (!Array.isArray(steps) || !steps.length || steps.length > 30) throw fail('INVALID_ARGUMENTS', 'Batch requires 1..30 steps');
  for (const [index, step] of steps.entries()) {
    const nonempty = value => typeof value === 'string' && Boolean(value.trim());
    const keys = { click: ['op', 'target', 'expect'], follow: ['op', 'target', 'expect'], fill: ['op', 'target', 'value', 'expect'],
      tap: ['op', 'target', 'x', 'y', 'expect'],
      scroll: ['op', 'direction', 'target', 'distance', 'expect'], wait: ['op', 'text', 'absent'] };
    if (!step || !keys[step.op] || Object.keys(step).some(key => !keys[step.op].includes(key)) ||
        (['click', 'follow', 'fill', 'tap'].includes(step.op) && !nonempty(step.target)) ||
        (step.op === 'tap' && ![step.x, step.y].every(value => Number.isFinite(value) && value >= 0 && value < 1)) ||
        (step.op === 'fill' && typeof step.value !== 'string') ||
        (step.op === 'wait' && !nonempty(step.text)) ||
        (step.absent !== undefined && typeof step.absent !== 'boolean') ||
        (step.op === 'scroll' && !['up', 'down', 'top', 'bottom'].includes(step.direction)) ||
        (step.distance !== undefined && (!['up', 'down'].includes(step.direction) ||
          !Number.isInteger(step.distance) || step.distance < 1 || step.distance > 10000)) ||
        (step.target !== undefined && !nonempty(step.target)) ||
        (step.expect !== undefined && !nonempty(step.expect))) {
      const hint = step?.op === 'scroll' ? ' Use {"op":"scroll","direction":"down","distance":800}; target is an optional observed container.'
        : step?.op === 'tap' ? ' Use {"op":"tap","target":"@canvasID","x":0.5,"y":0.5}; x,y must be numbers in [0,1).'
          : ' See --help.';
      throw fail('INVALID_ARGUMENTS', `Invalid batch step ${index + 1}.${hint} No steps were dispatched`);
    }
  }
  return steps;
};

export const makeSnapshot = (inspection, scope) => {
  const document = inspection.documents?.[0];
  if (!document || inspection.documents.length !== 1) {
    throw fail('PREVIEW_NOT_READY', inspection.diagnostics?.documentSelection?.reason || 'No readable business document');
  }
  const controls = document.controls || [];
  const identity = hash(JSON.stringify([document.pageTargetId, document.frameId, document.documentKey, document.documentNodeId,
    document.text, controls.map(control => [control.backendNodeId, control.selector, control.signature, control.value])]));
  return { id: identity, scope, route: document.renderedRoute || '', state: inspection.state,
    text: document.text, textTruncated: document.textTruncated,
    frameId: document.frameId, documentKey: document.documentKey, documentNodeId: document.documentNodeId, pageTargetId: document.pageTargetId,
    targetId: document.targetId, loaderId: document.loaderId,
    controls: controls.map((control, index) => ({ ...control, id: `@${identity}-${index + 1}` })) };
};

export const assignSnapshotRefs = (snapshot, previous) => {
  const saved = previous?.refs || previous;
  let nextRef = Number.isSafeInteger(saved?.nextRef) && saved.nextRef > 0 ? saved.nextRef : 1;
  const owner = JSON.stringify([snapshot.browserId, snapshot.pageTargetId]);
  const documents = saved?.owner === owner ? structuredClone(saved.documents || {}) : {};
  const local = {};
  const controls = snapshot.controls.map((control, index) => {
    const binding = control.binding;
    const frameId = binding?.frameId ?? snapshot.frameId;
    const documentNodeId = binding?.documentNodeId ?? snapshot.documentNodeId;
    const documentKey = binding?.documentUrl ?? snapshot.documentKey;
    let id;
    if (snapshot.pageTargetId && frameId && documentNodeId && control.backendNodeId) {
      const slot = JSON.stringify([frameId, binding?.scope ?? snapshot.scope]);
      const identity = JSON.stringify([binding ? binding.targetId : snapshot.targetId,
        binding ? binding.loaderId : snapshot.loaderId, documentNodeId, documentKey]);
      if (documents[slot]?.identity !== identity) documents[slot] = { identity, nodes: {} };
      id = documents[slot].nodes[control.backendNodeId] ||= `@e${nextRef++}`;
    } else {
      const key = JSON.stringify([snapshot.id, index]);
      id = saved?.owner === owner && saved?.snapshotId === snapshot.id ? saved.local?.[key] : undefined;
      local[key] = id ||= `@e${nextRef++}`;
    }
    return { ...control, id };
  });
  return { ...snapshot, controls, refs: { owner, nextRef, documents, local, snapshotId: snapshot.id } };
};

export const compactSnapshot = (snapshot, { text = '', offset = 0, limit = 40 } = {}) => {
  const controls = snapshot.controls.filter(control => !text || control.label.includes(text));
  return { scope: snapshot.scope === 'interest-card' ? 'feed' : 'landing', route: snapshot.route,
    state: snapshot.state,
    text: snapshot.text.split('\n').filter(line => !text || line.includes(text)).join('\n'),
    ...(snapshot.textTruncated ? { textTruncated: true } : {}),
    controls: controls.slice(offset, offset + limit).map(({
      id, role, label, value, disabled, offscreen, scrollTop, evidence, confidence, diagnostics, size, actions, labelSource, readonly, testId,
    }) => ({
      id, role, label, ...(value !== undefined ? { value } : {}), ...(disabled ? { disabled } : {}),
      ...(offscreen ? { offscreen } : {}), ...(scrollTop !== undefined ? { scrollTop } : {}),
      ...(evidence ? { evidence } : {}),
      ...(confidence ? { confidence } : {}),
      ...(actions ? { actions } : {}), ...(labelSource ? { labelSource } : {}),
      ...(readonly ? { readonly } : {}),
      ...(testId ? { testId } : {}),
      ...(diagnostics?.length ? { diagnostics } : {}),
      ...(size ? { size } : {}),
    })),
    ...(controls.length > offset + limit ? { nextOffset: offset + limit } : {}), totalControls: controls.length };
};

const boundedObservation = snapshot => {
  const observation = compactSnapshot({ ...snapshot, text: snapshot.text || '', controls: snapshot.controls || [] }, { limit: 12 });
  return { ...observation, text: observation.text.slice(0, 500),
    ...(observation.text.length > 500 ? { textTruncated: true } : {}) };
};

export const errorResult = error => JSON.parse(redactLogLine(JSON.stringify({
  ok: false, code: error.code === 'EEXIST' ? 'SESSION_BUSY' : error.code || 'PCSDK_FAILED',
  error: error.message,
  ...(error.failedStep ? { failedStep: error.failedStep, phase: error.phase, steps: error.steps } : {}),
  ...(error.observation ? { observation: error.observation } : {}),
  ...(error.condition ? { condition: error.condition } : {}),
  ...(error.network ? { network: error.network } : {}),
  ...(error.diagnostics?.operation ? { operation: error.diagnostics.operation } : {}),
})));

export const resolveTarget = (snapshot, target) => {
  const normalize = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
  const matches = target.startsWith('@') ? snapshot.controls.filter(control => control.id === target)
    : snapshot.controls.filter(control => normalize(control.label) === normalize(target));
  if (matches.length !== 1) {
    throw fail(target.startsWith('@') ? 'STALE_REF' : matches.length ? 'AMBIGUOUS_TARGET' : 'TARGET_NOT_FOUND',
      'Use an exact label or a fresh ID from snapshot; no action dispatched');
  }
  if (matches[0].disabled) throw fail('TARGET_DISABLED', 'Target is disabled; no action dispatched');
  return matches[0];
};

export const readSnapshot = async (session, timeoutMs) => {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => {
    const budget = deadline - Date.now();
    if (budget <= 0) throw Object.assign(fail('CDP_TIMEOUT', 'Snapshot read budget exhausted'), { budgetExhausted: true });
    return budget;
  };
  const target = await boundPage(session, remaining(), async (_client, _sessionId, page) => page);
  const scope = samePreviewPage(target.url, session.previewUrl) ? 'interest-card' : 'landing-page';
  const inspection = await inspectPreviewState(session.cdpUrl, target.url, scope, {
    browserSession: session, pageTargetId: session.ownedTabId, withText: true, withControls: true, timeoutMs: remaining(),
  });
  const snapshot = makeSnapshot(inspection, scope);
  if (scope === 'interest-card') {
    const host = await inspectPreviewState(session.cdpUrl, target.url, 'feed-host', {
      browserSession: session, pageTargetId: session.ownedTabId, withText: true, withControls: true, timeoutMs: remaining(),
    });
    if (host.documents?.length === 1) {
      const hostSnapshot = makeSnapshot(host, 'feed-host');
      snapshot.id = hash(JSON.stringify([snapshot.id, hostSnapshot.id]));
      snapshot.controls.push(...hostSnapshot.controls.map(control => ({ ...control,
        binding: { scope: 'feed-host', frameId: hostSnapshot.frameId, documentUrl: hostSnapshot.documentKey,
          documentNodeId: hostSnapshot.documentNodeId, targetId: hostSnapshot.targetId, loaderId: hostSnapshot.loaderId } })));
    }
  }
  return { snapshot, url: target.url };
};

export const waitSnapshot = async (read, text, timeoutMs, scope = '', absent = false, opening = false) => {
  const deadline = Date.now() + timeoutMs;
  const normalize = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
  const expected = normalize(text);
  let previous = '';
  let quietSince = Date.now();
  let lastSnapshot;
  let ambiguousSince = 0;
  while (Date.now() < deadline) {
    let current;
    try {
      current = await read(Math.max(1, deadline - Date.now()));
    } catch (error) {
      if (error.code === 'CDP_TIMEOUT' && error.budgetExhausted && Date.now() >= deadline) break;
      if (error.code !== 'PREVIEW_NOT_READY') throw error;
      if (/ambiguous/u.test(error.message)) {
        ambiguousSince ||= Date.now();
        if (!opening || Date.now() - ambiguousSince >= 2000) throw error;
      }
      previous = '';
      await new Promise(resolve => setTimeout(resolve, Math.min(150, Math.max(0, deadline - Date.now()))));
      continue;
    }
    lastSnapshot = current.snapshot;
    const signature = JSON.stringify([current.snapshot.pageTargetId, current.snapshot.targetId, current.snapshot.frameId,
      current.snapshot.loaderId, current.snapshot.documentNodeId, current.snapshot.documentKey, current.snapshot.route, current.snapshot.scope]);
    const containsText = normalize(current.snapshot.text).includes(expected);
    const ready = current.snapshot.state === 'ready' && (!scope || current.snapshot.scope === scope) &&
      (!expected || (absent ? !containsText && !current.snapshot.textTruncated : containsText));
    if (ready && signature === previous && Date.now() - quietSince >= 500) return current;
    if (signature !== previous) quietSince = Date.now();
    previous = ready ? signature : '';
    await new Promise(resolve => setTimeout(resolve, Math.min(150, Math.max(0, deadline - Date.now()))));
  }
  throw Object.assign(fail('PREVIEW_WAIT_TIMEOUT',
    'Business document or expected text condition did not stay ready for 500ms; do not repeat the previous write'), {
    ...(lastSnapshot ? { observation: boundedObservation(lastSnapshot) } : {}),
    condition: { text: expected, absent: Boolean(absent), scope },
  });
};

const retryablePreparation = (receipt, step) => {
  if (!['click', 'follow', 'fill', 'tap'].includes(step.op) || receipt.operation?.outcome !== 'not-dispatched') return false;
  const reason = receipt.reason || receipt.attempts?.at(-1)?.reason;
  if (reason === 'stale-target') return !step.target.startsWith('@');
  return ['target-disabled', 'target-readonly', 'visible-target-not-found', 'target-document-hidden',
    'target-not-stable', 'target-outside-viewport', 'target-covered-or-outside-viewport',
    'target-frame-covered-or-outside-viewport', 'target-moved-before-dispatch'].includes(reason);
};

export const executeSteps = async (steps, { read, action, timeoutMs }) => {
  const results = [];
  let current;
  for (const [index, step] of steps.entries()) {
    let phase = 'resolve';
    try {
      if (step.op === 'wait') {
        phase = 'wait';
        current = await waitSnapshot(read, step.text, timeoutMs, '', step.absent);
        results.push({ step: index + 1, op: step.op, matched: true });
        continue;
      }
      const deadline = Date.now() + timeoutMs;
      let identity;
      let receipt;
      let preparationError;
      while (true) {
        if (preparationError && Date.now() >= deadline) throw preparationError;
        phase = 'resolve';
        try {
          current = await read(Math.max(1, deadline - Date.now()));
        } catch (error) {
          if (preparationError && error.code === 'CDP_TIMEOUT' && Date.now() >= deadline) throw preparationError;
          throw error;
        }
        const currentIdentity = JSON.stringify([current.snapshot.pageTargetId, current.snapshot.frameId,
          current.snapshot.documentKey, current.snapshot.documentNodeId, current.snapshot.route, current.snapshot.scope]);
        if (identity && identity !== currentIdentity) throw fail('SESSION_STALE', 'Business document changed during action preparation; no action dispatched');
        identity = currentIdentity;
        let control;
        try {
          control = step.target ? resolveTarget(current.snapshot, step.target) : null;
          if (step.op === 'fill' && control.readonly) throw fail('TARGET_READONLY', 'Target is readonly; no input dispatched');
        } catch (error) {
          if (!['TARGET_NOT_FOUND', 'TARGET_DISABLED', 'TARGET_READONLY'].includes(error.code) || Date.now() >= deadline) throw error;
          preparationError = error;
          await new Promise(resolve => setTimeout(resolve, Math.min(150, Math.max(0, deadline - Date.now()))));
          continue;
        }
        if (step.op === 'follow' && current.snapshot.scope !== 'interest-card') {
          throw fail('NOT_ON_FEED', 'follow starts on Feed; use click for landing-page navigation');
        }
        if (step.op === 'fill' && control.role !== 'textbox') throw fail('TARGET_NOT_EDITABLE', 'fill requires a textbox');
        if (['click', 'follow'].includes(step.op) && control?.actions?.includes('touch') && !control.actions.includes('click')) {
          throw fail('TARGET_TOUCH_ONLY', 'This control exposes touch handlers only; click is not supported and no action was dispatched');
        }
        if (step.op === 'tap' && control.role !== 'canvas') throw fail('TARGET_NOT_CANVAS', 'tap requires an observed Canvas ID; no action dispatched');
        const operation = { op: step.op === 'follow' ? 'click' : step.op, scope: current.snapshot.scope, activeOnly: true,
          frameId: current.snapshot.frameId, documentUrl: current.snapshot.documentKey, documentNodeId: current.snapshot.documentNodeId,
          ...control?.binding,
          ...(current.snapshot.route && !control?.binding ? { expectedRoute: current.snapshot.route } : {}),
          ...(control ? { target: { by: 'selector', value: control.selector, signature: control.signature,
            backendNodeId: control.backendNodeId } } : {}),
          ...(step.op === 'fill' ? { value: step.value } : {}),
          ...(step.op === 'tap' ? { point: { x: step.x, y: step.y } } : {}),
          ...(step.op === 'scroll' ? ['top', 'bottom'].includes(step.direction)
            ? { position: step.direction } : { deltaY: (step.direction === 'up' ? -1 : 1) * (step.distance ?? 600) } : {}) };
        phase = 'action';
        receipt = await action(operation, current.url, step.op === 'follow', Math.max(1, deadline - Date.now()));
        if (!receipt.ok && retryablePreparation(receipt, step) && Date.now() < deadline) {
          preparationError = Object.assign(
            fail('ACTION_FAILED', receipt.reason || receipt.attempts?.at(-1)?.reason),
            { diagnostics: { operation: receipt.operation } });
          await new Promise(resolve => setTimeout(resolve, Math.min(150, Math.max(0, deadline - Date.now()))));
          continue;
        }
        if (!receipt.ok) throw Object.assign(
          fail('ACTION_FAILED', receipt.reason || receipt.attempts?.at(-1)?.reason || 'Action was not applied'),
          { diagnostics: { operation: receipt.operation } });
        break;
      }
      const scroll = step.op === 'scroll' && receipt.match ? {
        mode: receipt.match.scrollMode,
        container: receipt.match.tag ? {
          tag: receipt.match.tag,
          ...(receipt.match.className ? { className: receipt.match.className } : {}),
        } : undefined,
        ...(receipt.match.before?.scrollTop !== undefined ? { before: receipt.match.before.scrollTop } : {}),
        ...(receipt.match.after?.scrollTop !== undefined ? { after: receipt.match.after.scrollTop } : {}),
        ...(receipt.match.requestedScrollTop !== undefined ? { requested: receipt.match.requestedScrollTop } : {}),
        ...(receipt.match.scrollHeight !== undefined && receipt.match.clientHeight !== undefined
          ? { maximum: Math.max(0, receipt.match.scrollHeight - receipt.match.clientHeight) } : {}),
      } : undefined;
      results.push({ step: index + 1, op: step.op, outcome: receipt.operation?.outcome,
        ...(receipt.match?.dispatchMethod ? { dispatchMethod: receipt.match.dispatchMethod, point: receipt.match.point } : {}),
        ...(receipt.navigation ? { navigation: receipt.navigation } : {}),
        ...(receipt.match?.atBoundary !== undefined ? { atBoundary: receipt.match.atBoundary } : {}),
        ...(receipt.match?.moved !== undefined ? { moved: receipt.match.moved } : {}),
        ...(scroll ? { scroll } : {}) });
      phase = 'post-action';
      current = await waitSnapshot(read, step.expect || '', timeoutMs, step.op === 'follow' ? 'landing-page' : '');
      if (step.expect) results.at(-1).matched = true;
    } catch (error) {
      error.steps = results;
      error.failedStep = index + 1;
      error.phase = phase;
      if (!error.observation && current?.snapshot && ['resolve', 'action'].includes(phase)) {
        error.observation = boundedObservation(current.snapshot);
      }
      throw error;
    }
  }
  return { current, steps: results };
};

export const runCli = async options => {
  if (options.command === 'doctor') return doctor(options);
  const steps = parseSteps(options.command === 'network' && options.inputs.length ? 'run' : options.command, options.inputs);
  if (options.command === 'wait' && options.absent) steps[0].absent = true;
  const selectors = options.command === 'inspect' ? normalizeLayoutSelectors(options.inputs[0]) : [];
  let session = options.command === 'open' ? await openPreview(options)
    : readSessionFile(options.sessionFile, { allowClosed: options.command === 'close' });
  if (!session.ownedTabId) throw fail('SESSION_UNBOUND', 'An owned tab is required; open a new named session');
  const save = patch => {
    session = { ...session, ...patch };
    writeSessionFile(options.sessionFile, session);
  };
  let refSnapshot = session.pcsdkRefs || session.pcsdkSnapshot;
  const read = async timeoutMs => {
    const current = await readSnapshot(session, timeoutMs);
    current.snapshot = assignSnapshotRefs({ ...current.snapshot, browserId: session.cdpUrl }, refSnapshot);
    refSnapshot = current.snapshot.refs;
    save({ pcsdkRefs: refSnapshot });
    return current;
  };
  let current;
  const result = { ok: true };
  const capture = async () => {
    await boundPage(session, options.timeoutMs, async (client, sessionId) => {
      const { data } = await client.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
      fs.mkdirSync(path.dirname(options.screenshot), { recursive: true });
      fs.writeFileSync(options.screenshot, Buffer.from(data, 'base64'));
    });
    return options.screenshot;
  };
  if (options.command === 'screenshot') return { ok: true, screenshot: await capture() };
  if (options.command === 'close') {
    const closed = await closeSession(session, options.timeoutMs);
    if (closed.ok) save({ sessionOpen: false, closedAt: new Date().toISOString() });
    return closed;
  }
  if (options.command === 'inspect') {
    const inspection = await boundPage(session, options.timeoutMs, (_client, _sessionId, target) =>
      inspectPreviewState(session.cdpUrl, target.url, samePreviewPage(target.url, session.previewUrl) ? 'interest-card' : 'landing-page',
        { browserSession: session, pageTargetId: session.ownedTabId, selectors, withText: true, withControls: true,
          timeoutMs: options.timeoutMs }));
    return { ...inspection, ok: true };
  }
  if (options.command === 'logs') {
    return boundPage(session, options.timeoutMs, async (client, sessionId, target) => {
      const scope = samePreviewPage(target.url, session.previewUrl) ? 'feed' : 'landing';
      if (options.trace) {
        const trace = await tracePreviewConsole(session.cdpUrl, target.url, {
          pageTargetId: session.ownedTabId, browserSession: session, durationMs: options.durationMs, limit: options.limit,
        });
        return { ...JSON.parse(redactLogLine(JSON.stringify(trace))), scope };
      }
      const armed = await client.call('Runtime.evaluate', { expression: collectorExpression(), returnByValue: true }, sessionId);
      const collected = await client.call('Runtime.evaluate', { expression: readCollectorExpression(), returnByValue: true }, sessionId);
      if (collected.exceptionDetails || !collected.result?.value?.epoch) {
        throw fail('CONSOLE_UNAVAILABLE', 'Preview console could not be read; do not treat this as an empty log');
      }
      const summary = consoleSnapshot(collected.result.value, { ...options, limit: options.limit });
      if (options.clear) {
        const through = Number(summary.cursor.slice(summary.cursor.lastIndexOf(':') + 1));
        await client.call('Runtime.evaluate', {
          expression: `(() => {
            const state = window.__ICB_PREVIEW_CONSOLE__;
            if (state.sequence <= ${through}) window.__ICB_PREVIEW_CONSOLE__.entries.length = 0;
            else state.entries = state.entries.filter(entry => entry.sequence > ${through});
          })()`,
        }, sessionId);
      }
      return { ok: true, scope, ...summary, ...(options.clear ? { cleared: true } : {}),
        collector: armed.result?.value,
        ...(armed.result?.value?.alreadyArmed === false ? { note: 'Collector armed now; earlier startup logs may be missing' } : {}) };
    });
  }
  const execute = () => executeSteps(steps, {
      read, timeoutMs: options.timeoutMs,
      action: async (operation, url, follow, remainingMs) => {
        let writeStarted = false;
        const persist = lastOperation => { if (writeStarted && lastOperation) save({ lastOperation }); };
        try {
          const dispatch = () => runPreviewFrameAction(session.cdpUrl, operation, url, {
            browserSession: session, timeoutMs: remainingMs,
            onWriteStart: lastOperation => { writeStarted = true; persist(lastOperation); },
          });
          const receipt = follow
            ? await followLanding(session, options, dispatch, save)
            : await dispatch();
          persist(receipt.operation);
          return receipt;
        } catch (error) {
          persist(error.diagnostics?.operation);
          throw error;
        }
      },
    });
  if (options.command === 'network') {
    const target = await boundPage(session, options.timeoutMs, async (_client, _sessionId, page) => page);
    let executed;
    const network = await observePreviewNetwork(session.cdpUrl, target.url, {
      targetId: session.ownedTabId, browserSession: session, durationMs: options.durationMs,
      urlIncludes: options.urlIncludes, onReady: async () => { if (steps.length) executed = await execute(); },
    });
    try {
      current = executed?.current || await read(options.timeoutMs);
    } catch (error) {
      error.network = network;
      throw error;
    }
    result.network = JSON.parse(redactLogLine(JSON.stringify(network)));
    result.ok = network.ok;
    if (executed) result.steps = executed.steps;
  } else if (steps.length) {
    const executed = await execute();
    current = executed.current;
    result.steps = executed.steps;
  } else {
    current = options.command === 'open'
      ? await waitSnapshot(read, '', options.timeoutMs, '', false, true) : await read(options.timeoutMs);
  }
  if (options.command === 'reconcile') {
    const evidence = session.pcsdkSnapshot;
    if (session.lastOperation?.outcome !== 'unknown' || !evidence || current.snapshot.textTruncated ||
        evidence.observedAt < session.lastOperation.startedAt || evidence.id !== current.snapshot.id) {
      throw fail('RECONCILE_REQUIRES_SNAPSHOT', 'First snapshot and inspect this interrupted write; state must still match');
    }
    save({ lastOperation: { ...session.lastOperation, outcome: 'reconciled', conclusion: options.inputs[0],
      evidence: evidence.id, reconciledAt: new Date().toISOString() } });
    result.replayed = false;
  }
  save({ pcsdkSnapshot: { id: current.snapshot.id, observedAt: new Date().toISOString() } });
  if (options.screenshot) {
    result.screenshot = await capture();
  }
  return { ...result, ...compactSnapshot(current.snapshot, options) };
};

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
export const acquireLock = file => {
  try {
    return fs.openSync(file, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const owner = Number(fs.readFileSync(file, 'utf8'));
    if (!Number.isInteger(owner) || owner <= 0) throw fail('SESSION_BUSY', 'Invalid lock owner; inspect the lock before removing it');
    try {
      process.kill(owner, 0);
    } catch (probe) {
      if (probe.code !== 'ESRCH') throw error;
      throw fail('SESSION_BUSY', `Previous CLI process exited; inspect the write outcome, then remove ${file}`);
    }
    throw fail('SESSION_BUSY', 'Another command is using this session; wait for it to finish');
  }
};

if (isMain) {
  if (process.argv.slice(2).some(argument => ['-h', '--help'].includes(argument))) process.stdout.write(HELP);
  else {
    let options;
    let lock;
    try {
      options = parseCommand(process.argv.slice(2));
      fs.mkdirSync(path.dirname(options.sessionFile), { recursive: true, mode: 0o700 });
      lock = acquireLock(`${options.sessionFile}.lock`);
      fs.writeFileSync(lock, String(process.pid));
      const result = await runCli(options);
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.ok === false) process.exitCode = 1;
    } catch (error) {
      process.stdout.write(`${JSON.stringify(errorResult(error))}\n`);
      process.exitCode = error.code === 'INVALID_ARGUMENTS' ? 2 : 1;
    } finally {
      if (lock !== undefined) {
        fs.closeSync(lock);
        fs.rmSync(`${options.sessionFile}.lock`, { force: true });
      }
    }
  }
}
