#!/usr/bin/env node
':' //; exec node "$0" "$@"
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Page, takeTests, redact, SCREENSHOT_MODES, captureAfterTest } from './sdk.mjs';

export const DEFAULT_OUTPUT_ROOT = '/workspace/tmp/pcsdk-e2e';
const VISUAL_REQUIREMENTS = ['required', 'not-required'];

export const HELP = `Project PCSDK E2E (Node >= 22)
  node test/e2e/run.mjs --list
  node test/e2e/run.mjs --check
  node test/e2e/run.mjs --file tests/feed.e2e.mjs
  node test/e2e/run.mjs --grep CTA --tag smoke --fail-fast
  node test/e2e/run.mjs --report /workspace/tmp/pcsdk-e2e/RUN_ID
  node test/e2e/run.mjs --failed-from /workspace/tmp/pcsdk-e2e/RUN_ID/report.json
  node test/e2e/run.mjs --visual-from /workspace/tmp/pcsdk-e2e/RUN_ID/report.json
  node test/e2e/run.mjs --review /workspace/tmp/pcsdk-e2e/RUN_ID
  node test/e2e/run.mjs --review .../visual-review.json --image 001/result.png --status passed --finding "结果页完整"
  node test/e2e/run.mjs --review .../visual-review.json --updates review-results.json
Options: --project-root PATH, --output NEW_DIRECTORY, --allow-writes, --test-timeout-ms 120000,
  --screenshots none|explicit|failure|all (default none), --visual required|not-required (default required), --fail-fast.
explicit captures only page.screenshot and checkpoint requests written in the test.
failure also captures the end state of failed or blocked tests.
all captures each action, checkpoint and test end.
none disables every SDK screenshot, including explicit requests and failures.
Files are relative to test/e2e; --grep is a name substring; filters intersect.
--file imports only that file; report-based reruns import only referenced files.
Without a file/report scope, discovery imports all tests before name/tag filtering.
Inventory lists unloaded files separately; scoped success is not full-suite success.
Reports, sessions and screenshots default to /workspace/tmp/pcsdk-e2e/<run-id>/; --output overrides it.
--report accepts report.json or its run directory and prints failures, conditions, observations and actual screenshot paths.
--failed-from selects previous failed/blocked/not-run cases by file + name; no automatic retry.
--visual-from selects only cases that requested explicit visual evidence in a passed functional report.
--visual not-required declares a non-first iteration with no visual changes; it never marks images passed.
First delivery and visual changes keep --visual required. Captured images still require review.
--failed-from inherits the source report's visual requirement unless explicitly overridden.
--check imports and validates selected tests without opening a browser.
--fail-fast stops local iteration after the first failed or blocked case; final regression should omit it.
--review accepts visual-review.json or its run directory; alone it validates visual completion.
One exact --image can be marked passed|failed|blocked with a concrete --finding.
--updates accepts a JSON array (or {items: [...]}) of image/status/finding updates and applies them atomically.
Default: all tests/**/*.e2e.mjs, sequential isolated sessions, no retries.
Business write cases require writes:true AND explicit --allow-writes authorization.
Exit 0: selected functional tests passed. Visual review remains pending or not-run (no screenshots).
Exit 1: failed/blocked/not-run; exit 2: configuration/no matching tests.
`;

export function parseArgs(args) {
  const options = {};
  const values = new Set(['--file', '--grep', '--tag', '--project-root', '--output', '--test-timeout-ms',
    '--report', '--failed-from', '--visual-from', '--screenshots', '--review', '--image', '--status', '--finding',
    '--updates', '--visual']);
  for (let index = 0; index < args.length; index++) {
    const key = args[index];
    if (Object.hasOwn(options, key.slice(2))) {
      if (key === '--tag') {
        throw new Error('--tag accepts one value; choose one shared tag or combine it with --file/--grep');
      }
      throw new Error(`Repeated option: ${key}`);
    }
    if (['--list', '--check', '--allow-writes', '--fail-fast'].includes(key)) options[key.slice(2)] = true;
    else if (values.has(key) && args[index + 1] && !args[index + 1].startsWith('--')) options[key.slice(2)] = args[++index];
    else throw new Error(`Unknown or missing argument: ${key}`);
  }
  if (options['test-timeout-ms'] !== undefined &&
      (!Number.isInteger(Number(options['test-timeout-ms'])) || Number(options['test-timeout-ms']) < 1 ||
      Number(options['test-timeout-ms']) > 600000)) throw new Error('test-timeout-ms: 1..600000');
  if (options.screenshots && !SCREENSHOT_MODES.includes(options.screenshots)) throw new Error(`screenshots: ${SCREENSHOT_MODES.join('|')}`);
  if (options.visual && !VISUAL_REQUIREMENTS.includes(options.visual)) throw new Error(`visual: ${VISUAL_REQUIREMENTS.join('|')}`);
  if (options['failed-from'] && options['visual-from']) throw new Error('--failed-from and --visual-from are mutually exclusive');
  if (options['visual-from'] && options.screenshots && options.screenshots !== 'explicit') {
    throw new Error('--visual-from uses --screenshots explicit');
  }
  if (options['visual-from'] && options.visual === 'not-required') throw new Error('--visual-from requires --visual required');
  if (options.list && options.check) throw new Error('--list and --check are mutually exclusive');
  if (options.report && Object.keys(options).some(key => key !== 'report')) throw new Error('--report cannot be combined with execution options');
  if (options.review) {
    const reviewKeys = new Set(['review', 'image', 'status', 'finding', 'updates']);
    if (Object.keys(options).some(key => !reviewKeys.has(key))) throw new Error('--review cannot be combined with execution options');
    const mutation = ['image', 'status', 'finding'].filter(key => options[key] !== undefined);
    if (mutation.length && mutation.length !== 3) throw new Error('--review mutation requires --image, --status and --finding together');
    if (mutation.length && options.updates) throw new Error('--updates cannot be combined with --image/--status/--finding');
    if (options.status && !['passed', 'failed', 'blocked'].includes(options.status)) {
      throw new Error('--status must be passed, failed or blocked');
    }
  } else if (['image', 'status', 'finding', 'updates'].some(key => options[key] !== undefined)) {
    throw new Error('--image, --status, --finding and --updates require --review');
  }
  return options;
}

const shellArg = value => /^[A-Za-z0-9_./:@=+-]+$/u.test(String(value))
  ? String(value)
  : `'${String(value).replaceAll("'", "'\\''")}'`;
const runnerCommand = (...args) => ['node', 'test/e2e/run.mjs', ...args].map(shellArg).join(' ');
const unresolvedCodes = new Set([
  'ACTION_RESULT_UNKNOWN', 'CLI_TRANSPORT_UNKNOWN', 'SESSION_BUSY', 'TEST_TIMEOUT', 'PREVIEW_WAIT_TIMEOUT',
]);
const hasUnresolvedOutcome = entry => entry.recovery ||
  [entry.error, entry.captureError, entry.cleanupError].some(error => unresolvedCodes.has(error?.code)) ||
  entry.events?.some(event => unresolvedCodes.has(event.error?.code));
const resolveArtifact = (input, name, option) => {
  const candidate = path.resolve(input);
  const file = fs.statSync(candidate, { throwIfNoEntry: false })?.isDirectory()
    ? path.join(candidate, name)
    : candidate;
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`${option} must name an existing ${name} or run directory`);
  }
  return file;
};
const visualRequired = report => report.missingVisualEvidence?.length || report.visualRequirement !== 'not-required' ||
  report.tests?.some(entry => entry.screenshots?.length) ||
  ['pending', 'failed', 'blocked'].includes(report.visualStatus);
const completionGate = report => report.functionalStatus !== 'passed' ? 'functional-failed'
  : report.missingVisualEvidence?.length ? 'visual-evidence-missing'
    : report.visualStatus === 'passed' || !visualRequired(report) ? 'complete'
      : ['failed', 'blocked'].includes(report.visualStatus) ? 'visual-failed' : 'visual-review-required';
const visualRequestsOf = entry => entry.expectedVisualRequests || entry.visualRequests || [];
const hasVisualRequestMetadata = report => report.tests?.length > 0 &&
  report.tests.every(entry => Array.isArray(entry.visualRequests));
const nextCommandsForReport = (report, output) => {
  const commands = { report: runnerCommand('--report', output) };
  if (report.functionalStatus !== 'passed') {
    const failed = (report.tests || []).filter(entry => ['failed', 'blocked', 'not-run'].includes(entry.status));
    const unresolved = failed.some(hasUnresolvedOutcome);
    if (failed.length && !unresolved) {
      commands.failedRun = runnerCommand('--failed-from', path.join(output, 'report.json'));
    }
    return commands;
  }
  if (!visualRequired(report)) return commands;
  if (report.missingVisualEvidence?.length) {
    commands.visualRun = runnerCommand('--visual-from', path.join(output, 'report.json'));
    if (report.visualStatus === 'pending') commands.review = runnerCommand('--review', output);
    return commands;
  }
  if (report.visualStatus === 'pending' || ['failed', 'blocked'].includes(report.visualStatus)) {
    commands.review = runnerCommand('--review', output);
  } else if (report.visualStatus !== 'passed') {
    if (report.tests?.some(entry => entry.status === 'passed' && visualRequestsOf(entry).length)) {
      commands.visualRun = runnerCommand('--visual-from', path.join(output, 'report.json'));
    } else if (!hasVisualRequestMetadata(report)) {
      const filters = report.inventory?.filters || {};
      const args = [];
      for (const key of ['file', 'grep', 'tag']) {
        if (filters[key]) args.push(`--${key}`, filters[key]);
      }
      commands.visualRun = runnerCommand(...args, '--screenshots', 'explicit');
    }
  }
  return commands;
};

export function summarizeReport(report, output) {
  const functionalPassed = report.functionalStatus === 'passed';
  const needsVisualRequests = functionalPassed && visualRequired(report) &&
    report.visualStatus === 'not-run' && hasVisualRequestMetadata(report) &&
    !report.tests.some(entry => visualRequestsOf(entry).length);
  return redact({
    ok: functionalPassed,
    completionGate: completionGate(report),
    visualRequirement: report.visualRequirement || 'required',
    ...(needsVisualRequests ? { visualGuidance: 'Add page.screenshot() at required stable states, then rerun the affected functional cases before --visual-from.' } : {}),
    functionalStatus: report.functionalStatus, visualStatus: report.visualStatus, screenshotMode: report.screenshotMode,
    ...(report.missingVisualEvidence?.length ? { missingVisualEvidence: report.missingVisualEvidence } : {}),
    output,
    artifacts: {
      report: path.join(output, 'report.json'),
      screenshots: path.join(output, 'screenshots.json'),
      visualReview: path.join(output, 'visual-review.json'),
      html: path.join(output, 'report.html'),
    },
    nextCommands: nextCommandsForReport(report, output),
    inventory: report.inventory, counts: report.counts, durationMs: report.durationMs,
    tests: report.tests.map(entry => {
      const failure = entry.events?.find(event => event.error);
      const previous = failure && entry.events.slice(0, entry.events.indexOf(failure)).findLast(event => event.receipt?.scope);
      return {
        name: entry.name, file: entry.file, status: entry.status, durationMs: entry.durationMs,
        sessionFile: entry.sessionFile,
        ...(entry.captureError ? { captureError: entry.captureError } : {}),
        ...(entry.cleanupError ? { cleanupError: entry.cleanupError } : {}),
        ...(entry.recovery ? { recovery: entry.recovery } : {}),
        ...(entry.error ? { error: entry.error, command: failure?.command,
          condition: failure?.error?.receipt?.condition || entry.error.receipt?.condition,
          observation: failure?.error?.receipt?.observation || entry.error.receipt?.observation || (previous ? {
            scope: previous.receipt.scope, route: previous.receipt.route, text: previous.receipt.text?.slice(0, 600),
            controls: previous.receipt.controls?.slice(0, 12),
          } : undefined),
          recovery: entry.recovery || 'Inspect evidence before retry; do not replay an uncertain write',
        } : {}),
        screenshots: (entry.screenshots || []).map(image => ({
          name: image.name, scope: image.scope, route: image.route, path: path.relative(output, image.path),
        })),
      };
    }),
  });
}

const testKey = entry => JSON.stringify([entry.file, entry.name]);
export function selectPreviousFailures(entries, report) {
  if (!Array.isArray(report.tests)) throw new Error('Invalid previous report');
  const failed = report.tests.filter(entry => ['failed', 'blocked', 'not-run'].includes(entry.status));
  if (!failed.length) throw new Error('Previous report has no failed, blocked or not-run cases');
  for (const entry of failed) {
    if (hasUnresolvedOutcome(entry)) {
      throw new Error('Previous run has an unresolved outcome; inspect/reconcile its session before explicitly selecting a case');
    }
    if (!entries.some(current => testKey(current) === testKey(entry))) {
      throw new Error(`Previous case missing or renamed: ${entry.file} :: ${entry.name}; review inventory instead of silently dropping it`);
    }
  }
  const keys = new Set(failed.map(testKey));
  return entries.filter(entry => keys.has(testKey(entry)));
}

export function selectVisualCases(entries, report) {
  if (report.functionalStatus !== 'passed') {
    throw new Error('--visual-from requires a passed functional report');
  }
  if (!Array.isArray(report.tests)) throw new Error('Invalid previous report');
  const requested = report.tests.filter(entry => entry.status === 'passed' &&
    visualRequestsOf(entry).length);
  if (!requested.length) {
    throw new Error('Previous report recorded no explicit screenshot requests; add page.screenshot() or checkpoint(..., { screenshot: true })');
  }
  for (const entry of requested) {
    if (!entries.some(current => testKey(current) === testKey(entry))) {
      throw new Error(`Previous visual case missing or renamed: ${entry.file} :: ${entry.name}`);
    }
  }
  const keys = new Set(requested.map(testKey));
  return entries.filter(entry => keys.has(testKey(entry)));
}

const lineNumberAt = (source, index) => source.slice(0, index).split('\n').length;
export function preflightTestFiles(files) {
  const issues = [];
  const rules = [
    {
      code: 'WAIT_FOR_TEXT_ARRAY',
      pattern: /\bpage\s*\.\s*waitForText\s*\(\s*\[/gu,
      message: 'waitForText accepts one string; use waitForAnyText([...])',
    },
    {
      code: 'ASSERTION_AS_BRANCH',
      pattern: /\bexpect\s*\([\s\S]{0,240}?\)\s*\.[\s\S]{0,160}?\.catch\s*\(\s*\(\s*\)\s*=>\s*false\s*\)/gu,
      message: 'Do not use an expected assertion failure as a branch; read one page.snapshot() instead',
    },
    {
      code: 'CONCURRENT_PAGE_OPERATIONS',
      pattern: /\bPromise\s*\.\s*all\s*\(\s*\[[\s\S]{0,400}?\b(?:page|expect)\s*[.(]/gu,
      message: 'Await PCSDK page operations sequentially; one session cannot run concurrent commands',
    },
  ];
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const rule of rules) {
      for (const match of source.matchAll(rule.pattern)) {
        issues.push({ code: rule.code, file, line: lineNumberAt(source, match.index), message: rule.message });
      }
    }
  }
  if (issues.length) {
    const details = issues.map(issue => `${issue.file}:${issue.line} ${issue.code}: ${issue.message}`).join('\n');
    throw new Error(`E2E preflight failed before browser startup:\n${details}`);
  }
  return { ok: true, files: files.length, issues: [] };
}

export function preflightTestEntries(entries) {
  const warnings = entries.flatMap(entry => /\bexpect\s*\(/u.test(entry.run.toString()) ? [] : [{
    code: 'NO_VISIBLE_ASSERTION',
    file: entry.file,
    test: entry.name,
    message: 'No direct SDK expect(...) call is visible in this test; add a business assertion or verify that a called helper contains it',
  }]);
  return { warnings };
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/gu,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(redact(value), null, 2)}\n`, { mode: 0o600 });
const visualRequestKey = request => JSON.stringify(request.type === 'checkpoint'
  ? ['checkpoint', request.name] : ['screenshot', request.path || null]);
const missingVisualEvidenceOf = report => report.tests.flatMap(entry => {
  const captured = (entry.screenshots || []).filter(image => {
    const file = image.visualRequest && fs.statSync(image.path, { throwIfNoEntry: false });
    return file?.isFile() && file.size > 0;
  }).map(image => visualRequestKey(image.visualRequest));
  return (entry.expectedVisualRequests || []).flatMap(request => {
    const index = captured.indexOf(visualRequestKey(request));
    if (index === -1) return [{ file: entry.file, test: entry.name, request }];
    captured.splice(index, 1);
    return [];
  });
});
const visualStatusOf = items => {
  if (!items.length) return 'not-run';
  const allowed = new Set(['passed', 'failed', 'blocked', 'pending']);
  const invalid = items.filter(item => !allowed.has(item.status) ||
    (item.status !== 'pending' && (!Array.isArray(item.findings) || !item.findings.some(finding => String(finding).trim()))));
  if (invalid.length) throw new Error(`Invalid visual review items: ${invalid.map(item => item.path).join(', ')}`);
  if (items.some(item => item.status === 'failed')) return 'failed';
  if (items.some(item => item.status === 'blocked')) return 'blocked';
  if (items.some(item => item.status === 'pending')) return 'pending';
  return 'passed';
};
const reviewSummary = (review, report, output) => {
  const pending = review.items.filter(item => item.status === 'pending').map(({ path: image, test, name, route }) =>
    ({ image, test, name, route }));
  const pendingBatches = Object.values(Object.groupBy(pending, item => item.test || 'unassigned'));
  return {
    ok: completionGate(report) === 'complete',
    completionGate: completionGate(report),
    functionalStatus: report.functionalStatus,
    visualRequirement: report.visualRequirement || 'required',
    visualStatus: review.status,
    ...(report.missingVisualEvidence?.length ? { missingVisualEvidence: report.missingVisualEvidence } : {}),
    counts: Object.fromEntries(['passed', 'failed', 'blocked', 'pending'].map(status =>
      [status, review.items.filter(item => item.status === status).length])),
    remaining: pending.length,
    nextPendingImage: pending[0] || null,
    pending, pendingBatches,
    updatesTemplate: pending.map(item => ({ image: item.image, status: 'passed', finding: '' })),
    nextCommands: nextCommandsForReport(report, output),
  };
};
const renderReportHtml = (report, batches, visualStatus) => `<!doctype html><meta charset="utf-8">
<title>PCSDK E2E evidence</title><style>body{font:16px system-ui;margin:24px}section{display:flex;flex-wrap:wrap;gap:16px}figure{margin:0;width:360px}img{max-width:100%;border:1px solid #ddd}pre{white-space:pre-wrap}</style>
<h1>PCSDK E2E evidence</h1><p>Functional: ${escapeHtml(report.functionalStatus)}. Visual: ${escapeHtml(visualStatus)}. Visual requirement: ${escapeHtml(report.visualRequirement || 'required')}; screenshots are not approval.</p>
<pre>${escapeHtml(JSON.stringify(redact(report.tests.map(({ name, status, error }) => ({ name, status, error }))), null, 2))}</pre>
${batches.map((batch, index) => `<h2>Batch ${index + 1}</h2><section>${batch.map(image =>
    `<figure><a href="${escapeHtml(image.path)}"><img loading="lazy" src="${escapeHtml(image.path)}"></a><figcaption>${escapeHtml(image.test)} / ${escapeHtml(image.name)} / ${escapeHtml(image.scope)}</figcaption></figure>`).join('')}</section>`).join('')}`;

export function writeReport(output, report) {
  const batches = report.tests.map(entry => (entry.screenshots || []).map(image => ({
    ...image, test: entry.name, path: path.relative(output, image.path),
  }))).filter(batch => batch.length);
  const screenshots = batches.flat();
  const visualStatus = report.visualStatus || 'pending';
  writeJson(path.join(output, 'report.json'), report);
  writeJson(path.join(output, 'screenshots.json'), { visualStatus, screenshotMode: report.screenshotMode, batches });
  writeJson(path.join(output, 'visual-review.json'), {
    status: visualStatus, items: screenshots.map(image => ({ ...image, status: 'pending', findings: [] })),
  });
  fs.writeFileSync(path.join(output, 'report.html'), renderReportHtml(report, batches, visualStatus));
}

export function reviewVisualEvidence(reviewFile, update) {
  const file = resolveArtifact(reviewFile, 'visual-review.json', '--review');
  if (path.basename(file) !== 'visual-review.json') throw new Error('--review must name visual-review.json or its run directory');
  const output = path.dirname(file);
  const reportFile = path.join(output, 'report.json');
  const screenshotsFile = path.join(output, 'screenshots.json');
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  const screenshots = JSON.parse(fs.readFileSync(screenshotsFile, 'utf8'));
  const review = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(review.items) || !Array.isArray(screenshots.batches)) throw new Error('Invalid visual review artifacts');
  const expectedPaths = screenshots.batches.flat().map(item => item.path).sort();
  const reviewPaths = review.items.map(item => item.path).sort();
  if (expectedPaths.length !== reviewPaths.length || expectedPaths.some((image, index) => image !== reviewPaths[index])) {
    throw new Error('Visual review items do not match screenshots.json');
  }
  const updates = update ? (Array.isArray(update) ? update : [update]) : [];
  const validated = [];
  const seen = new Set();
  const findings = new Set();
  for (const item of updates) {
    if (!item || typeof item !== 'object' || !['passed', 'failed', 'blocked'].includes(item.status) ||
        typeof item.image !== 'string' || typeof item.finding !== 'string') {
      throw new Error('Each visual update requires image, status passed|failed|blocked and finding');
    }
    const image = item.image.replaceAll('\\', '/');
    if (path.isAbsolute(image) || image.split('/').includes('..')) throw new Error('--image must be an exact relative screenshot path');
    if (seen.has(image)) throw new Error(`Duplicate visual update: ${image}`);
    seen.add(image);
    const matches = review.items.filter(entry => entry.path === image);
    if (matches.length !== 1) throw new Error(`Visual item matches: ${matches.length}; use an exact path from --review summary`);
    if (!item.finding.trim()) throw new Error('--finding must describe evidence from the actual image');
    const finding = item.finding.trim();
    if (updates.length > 1 && findings.has(finding)) {
      throw new Error('Batch visual updates require a distinct finding for each image');
    }
    findings.add(finding);
    const imageFile = path.resolve(output, image);
    if (!imageFile.startsWith(`${output}${path.sep}`) || !fs.statSync(imageFile, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Screenshot does not exist: ${image}`);
    }
    validated.push({ target: matches[0], status: item.status, finding });
  }
  for (const item of validated) {
    item.target.status = item.status;
    item.target.review = item.status;
    item.target.findings = [item.finding];
  }
  review.status = visualStatusOf(review.items);
  report.visualStatus = review.status;
  if (report.tests.some(entry => entry.expectedVisualRequests)) {
    report.missingVisualEvidence = missingVisualEvidenceOf(report);
  }
  screenshots.visualStatus = review.status;
  writeJson(file, review);
  writeJson(reportFile, report);
  writeJson(screenshotsFile, screenshots);
  fs.writeFileSync(path.join(output, 'report.html'), renderReportHtml(report, screenshots.batches, review.status));
  return reviewSummary(review, report, output);
}

export async function runTests(selected, { projectRoot, output, allowWrites = false, testTimeoutMs = 120000, screenshots = 'none',
  inventory, visualRequirement = 'required', visualSourceReport, failFast = false, pageFactory = options => new Page(options) }) {
  if (!selected.length) throw new Error('No matching tests; nothing executed');
  if (!SCREENSHOT_MODES.includes(screenshots)) throw new Error(`screenshots: ${SCREENSHOT_MODES.join('|')}`);
  if (!VISUAL_REQUIREMENTS.includes(visualRequirement)) throw new Error(`visual: ${VISUAL_REQUIREMENTS.join('|')}`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.mkdirSync(output, { mode: 0o700 });
  if (!Number.isInteger(testTimeoutMs) || testTimeoutMs < 1 || testTimeoutMs > 600000) throw new Error('Invalid test timeout');
  const report = { runId: path.basename(output), startedAt: new Date().toISOString(), functionalStatus: 'pending',
    visualStatus: screenshots === 'none' ? 'not-run' : 'pending', screenshotMode: screenshots,
    failFast, visualRequirement,
    selected: selected.length, inventory, tests: selected.map(entry => ({
      name: entry.name, file: entry.file, tags: entry.tags, status: 'not-run',
      ...(visualSourceReport ? { expectedVisualRequests: visualRequestsOf(
        visualSourceReport.tests.find(previous => testKey(previous) === testKey(entry)) || {},
      ) } : {}),
    })) };
  writeReport(output, report);
  let stopReason = '';
  for (const [index, entry] of selected.entries()) {
    const result = report.tests[index];
    if (stopReason || (entry.writes && !allowWrites)) {
      result.status = stopReason ? 'not-run' : 'blocked';
      result.error = stopReason || 'Business writes require explicit authorization and --allow-writes';
      if (!stopReason && failFast) stopReason = `Fail-fast stopped after blocked case ${entry.name}`;
      continue;
    }
    const outputDir = path.join(output, String(index + 1).padStart(3, '0'));
    fs.mkdirSync(outputDir);
    const page = pageFactory({ projectRoot, outputDir, sessionFile: path.join(outputDir, 'session.json'), screenshots });
    const started = Date.now();
    page.deadline = started + testTimeoutMs;
    result.sessionFile = page.sessionFile;
    result.status = 'running';
    writeReport(output, report);
    let timer;
    try {
      await Promise.race([
        Promise.resolve().then(async () => { await entry.run({ page }); await page.finish(); }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(
          Object.assign(new Error('Test timed out; do not replay operations automatically'), { code: 'TEST_TIMEOUT' }),
        ), testTimeoutMs); }),
      ]);
      if (!page.assertions) throw Object.assign(new Error('No business assertion; screenshots/actions alone cannot pass'), { code: 'NO_ASSERTIONS' });
      result.status = 'passed';
    } catch (error) {
      const unavailable = (page.events[0]?.command === 'open' && page.events[0]?.error && !page.latest) ||
        error.code?.startsWith('WEBGL_');
      result.status = unavailable || error.code === 'NO_ASSERTIONS' ? 'blocked' : 'failed';
      result.error = { code: error.code, message: error.message, ...(error.receipt ? { receipt: error.receipt } : {}) };
      if (unavailable) stopReason = `Preview unavailable in ${entry.name}; restore the environment before running remaining tests`;
      if (error.code === 'TEST_TIMEOUT') {
        await page.cancel();
        stopReason = `Test deadline exceeded in ${entry.name}; inspect the session before retrying`;
      }
      if (!stopReason && failFast) stopReason = `Fail-fast stopped after ${result.status} case ${entry.name}`;
    } finally {
      clearTimeout(timer);
      const timedOut = result.error?.code === 'TEST_TIMEOUT';
      if (!timedOut && !page.ended) {
        try { await page.finish(); } catch {}
      }
      if (!timedOut) page.deadline = Infinity;
      const hasSession = page.latest || fs.existsSync(page.sessionFile);
      if (hasSession && !timedOut) {
        try {
          if (captureAfterTest(screenshots, result.status)) await page.capture(result.status === 'passed' ? 'final' : 'failure');
        }
        catch (error) { result.captureError = { code: error.code, message: error.message }; result.status = 'failed'; }
        try { result.logs = await page.command('logs'); }
        catch (error) { result.logError = { code: error.code, message: error.message }; }
      }
      if (page.uncertain) {
        stopReason = `Unknown action outcome in ${entry.name}; inspect and reconcile its session before another run`;
        result.status = 'failed';
        result.recovery = stopReason;
      } else if (hasSession && !timedOut) {
        try { await page.command('close'); }
        catch (error) { result.cleanupError = { code: error.code, message: error.message }; result.status = 'failed'; }
      }
      result.assertions = page.assertions;
      result.durationMs = Date.now() - started;
      result.commandCount = page.events.filter(event => event.command).length;
      result.controls = [...page.controlInventory.values()];
      result.events = page.events;
      result.screenshots = page.screenshots;
      result.visualRequests = page.visualRequests;
      if (failFast && result.status !== 'passed' && !stopReason) {
        stopReason = `Fail-fast stopped after ${result.status} case ${entry.name}`;
      }
      page.ended = true;
      writeReport(output, report);
    }
  }
  report.functionalStatus = report.tests.every(entry => entry.status === 'passed') ? 'passed' : 'incomplete';
  report.visualStatus = report.tests.some(entry => entry.screenshots?.length) ? 'pending' : 'not-run';
  if (visualSourceReport) report.missingVisualEvidence = missingVisualEvidenceOf(report);
  report.finishedAt = new Date().toISOString();
  report.durationMs = Date.parse(report.finishedAt) - Date.parse(report.startedAt);
  report.counts = Object.fromEntries(['passed', 'failed', 'blocked', 'not-run'].map(status =>
    [status, report.tests.filter(entry => entry.status === status).length]));
  writeReport(output, report);
  return report;
}

export async function main(args) {
  if (args.includes('--help')) { console.log(HELP); return; }
  const options = parseArgs(args);
  if (options.report) {
    const file = resolveArtifact(options.report, 'report.json', '--report');
    console.log(JSON.stringify(summarizeReport(JSON.parse(fs.readFileSync(file, 'utf8')), path.dirname(file)), null, 2));
    return;
  }
  const suiteRoot = path.dirname(fileURLToPath(import.meta.url));
  if (options.review) {
    let updates = options.image ? {
      image: options.image, status: options.status, finding: options.finding,
    } : null;
    if (options.updates) {
      const updatesFile = path.resolve(options.updates);
      if (!fs.statSync(updatesFile, { throwIfNoEntry: false })?.isFile()) {
        throw new Error('--updates must name an existing JSON file');
      }
      const parsed = JSON.parse(fs.readFileSync(updatesFile, 'utf8'));
      updates = Array.isArray(parsed) ? parsed : parsed.items;
      if (!Array.isArray(updates) || !updates.length) throw new Error('--updates JSON must contain a non-empty array or {items: [...]}');
    }
    const summary = reviewVisualEvidence(options.review, updates);
    console.log(JSON.stringify(summary, null, 2));
    if (!updates && !summary.ok) process.exitCode = 1;
    return;
  }
  const files = [];
  const collect = directory => {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Symlink in test tree must be resolved explicitly: ${file}`);
      if (entry.isFile() && /\.e2e\./u.test(entry.name) && !entry.name.endsWith('.e2e.mjs')) {
        throw new Error(`Unsupported E2E filename (use .e2e.mjs): ${file}`);
      }
      if (entry.isDirectory()) collect(file);
      else if (entry.isFile() && file.endsWith('.e2e.mjs')) files.push(file);
    }
  };
  collect(path.join(suiteRoot, 'tests'));
  const requestedFile = options.file ? path.resolve(suiteRoot, options.file) : '';
  if (requestedFile && (!requestedFile.startsWith(`${suiteRoot}${path.sep}`) || !requestedFile.endsWith('.e2e.mjs'))) {
    throw new Error('--file must name a .e2e.mjs file inside test/e2e');
  }
  if (requestedFile && !files.includes(requestedFile)) throw new Error('--file is not a discovered test inside tests/');
  const sourceReport = options['failed-from'] || options['visual-from'];
  const previousReport = sourceReport ? JSON.parse(fs.readFileSync(
    resolveArtifact(sourceReport, 'report.json', options['failed-from'] ? '--failed-from' : '--visual-from'), 'utf8')) : null;
  let loadedFiles = requestedFile ? [requestedFile] : files;
  if (previousReport) {
    const selectCases = options['failed-from'] ? selectPreviousFailures : selectVisualCases;
    const previousCases = selectCases(previousReport.tests, previousReport);
    loadedFiles = [...new Set(previousCases.map(entry => {
      if (typeof entry.file !== 'string') throw new Error('Previous case must include its file');
      const file = path.resolve(suiteRoot, entry.file);
      if (!files.includes(file)) throw new Error(`Previous case file missing or renamed: ${entry.file}`);
      return file;
    }))];
  }
  const selected = [];
  const fileInventory = [];
  for (const file of loadedFiles) {
    await import(pathToFileURL(file).href);
    const entries = takeTests();
    if (!entries.length) throw new Error(`No registered tests in ${file}; do not silently omit this file`);
    const relative = path.relative(suiteRoot, file);
    fileInventory.push({ file: relative, tests: entries.length });
    selected.push(...entries.map(entry => ({ ...entry, file: relative })));
  }
  const candidates = options['failed-from']
    ? selectPreviousFailures(selected, previousReport)
    : options['visual-from']
      ? selectVisualCases(selected, previousReport)
      : selected;
  const filtered = candidates.filter(entry => (!requestedFile || path.resolve(suiteRoot, entry.file) === requestedFile) &&
    (!options.grep || entry.name.includes(options.grep)) &&
    (!options.tag || entry.tags.includes(options.tag)));
  if (!filtered.length) throw new Error('No matching tests; --grep is a literal substring, not a regex. Use --tag or --list to check names');
  const selectedFiles = [...new Set(filtered.map(entry => path.resolve(suiteRoot, entry.file)))];
  const preflight = { ...preflightTestFiles(selectedFiles), ...preflightTestEntries(filtered) };
  const visualRequirement = options['visual-from'] ? 'required'
    : options.visual || previousReport?.visualRequirement || 'required';
  const inventory = {
    scope: sourceReport ? 'report' : requestedFile ? 'file' : 'suite',
    files: fileInventory, discovered: selected.length, selected: filtered.length,
    unloadedFiles: files.filter(file => !loadedFiles.includes(file)).map(file => path.relative(suiteRoot, file)),
    filteredOut: selected.filter(entry => !filtered.includes(entry)).map(({ name, file }) => ({ name, file })),
    filters: { file: options.file, grep: options.grep, tag: options.tag },
    preflightWarnings: preflight.warnings,
    sourceReport,
    selection: options['failed-from'] ? 'failed' : options['visual-from'] ? 'visual' : 'filters',
  };
  if (options.list) {
    console.log(JSON.stringify(filtered.map(({ run, ...entry }) => entry), null, 2));
    return;
  }
  if (options.check) {
    console.log(JSON.stringify({ ...preflight, selected: filtered.length, inventory, visualRequirement,
      tests: filtered.map(({ run, ...entry }) => entry) }, null, 2));
    return;
  }
  const output = path.resolve(options.output || path.join(DEFAULT_OUTPUT_ROOT, `${Date.now()}-${randomUUID().slice(0, 8)}`));
  const report = await runTests(filtered, {
    projectRoot: path.resolve(options['project-root'] || path.join(suiteRoot, '../..')),
    output, allowWrites: options['allow-writes'], testTimeoutMs: Number(options['test-timeout-ms'] || 120000),
    screenshots: options['visual-from'] ? 'explicit' : options.screenshots || 'none',
    visualSourceReport: options['visual-from'] || previousReport?.tests.some(entry => entry.expectedVisualRequests)
      ? previousReport : undefined,
    failFast: options['fail-fast'], visualRequirement, inventory,
  });
  const summary = summarizeReport(report, output);
  summary.tests = summary.tests.map(({ screenshots: images, ...entry }) => ({
    ...entry, screenshotCount: images.length,
    ...(entry.error || entry.captureError || entry.cleanupError ? { screenshots: images.slice(-2) } : {}),
  }));
  console.log(JSON.stringify(summary));
  if (report.functionalStatus !== 'passed') process.exitCode = 1;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)); }
  catch (error) { console.log(JSON.stringify({ ok: false, error: error.message })); process.exitCode = 2; }
}
