// The sandbox Chrome starts with --disable-gpu and has no GPU, so getContext('webgl') returns null and every WebGL
// canvas screenshots as its bare background. SwiftShader (CPU rendering) restores WebGL; capture itself already works.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { CdpClient, summarizePageUrl, validateCdpUrl } from './cdp-client.mjs';
import { resolveBrowserEndpoint } from './probe-browser-health.mjs';

export const WEBGL_FLAG = '--enable-unsafe-swiftshader';
const SUPERVISOR_CONFIG = '/var/run/gem/browser-supervisor.json';
const BROWSER_PID_FILE = '/var/run/gem/browser.pid';
const SOURCE_DIRS = ['opencard/src', 'src'];
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'dist-tt', 'dist-web']);
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);
const WEBGL_SOURCE = new RegExp([
  String.raw`type\s*=\s*\{?\s*["'\x60](?:webgl2?|experimental-webgl)["'\x60]`,
  String.raw`getContext\(\s*["'\x60](?:webgl2?|experimental-webgl)["'\x60]`,
  String.raw`["']@open-dy/threejs["']`,
].join('|'), 'u');

const ENABLE_STEP = 'retry pcsdk doctor when the managed browser is idle; WebGL enablement is automatic';
const REBUILD_STEP = 'Chrome restarted: run pcsdk open with a new --session; old tabs, refs and frame ids are void';

const codedError = (message, code) => Object.assign(new Error(message), { code });

// Lists up to five source files that use WebGL; a template-only 2D canvas does not count.
export const detectProjectWebgl = (projectRoot, { maxFiles = 3000 } = {}) => {
  const files = [];
  let scanned = 0;
  const walk = directory => {
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= 5 || scanned >= maxFiles) return;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name) && !entry.name.startsWith('.')) walk(full);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
        scanned += 1;
        try {
          if (fs.statSync(full).size <= 1_000_000 && WEBGL_SOURCE.test(fs.readFileSync(full, 'utf8'))) {
            files.push(path.relative(projectRoot, full));
          }
        } catch {}
      }
    }
  };
  for (const directory of SOURCE_DIRS) walk(path.join(projectRoot, directory));
  return { usesWebgl: files.length > 0, files };
};

// Launch flags of the running sandbox Chrome; null outside the sandbox or when the PID file is unreadable.
export const readBrowserLaunchFlags = ({ pidFile = BROWSER_PID_FILE, procRoot = '/proc' } = {}) => {
  try {
    const pid = fs.readFileSync(pidFile, 'utf8').trim();
    if (!/^[1-9][0-9]*$/u.test(pid)) return null;
    // Chrome rewrites its process title, so cmdline is often one space-joined string rather than NUL-separated argv.
    const args = fs.readFileSync(path.join(procRoot, pid, 'cmdline'), 'utf8').split(/[\0\s]+/u).filter(Boolean);
    const stat = fs.readFileSync(path.join(procRoot, pid, 'stat'), 'utf8');
    const parentPid = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1];
    let parent = '';
    try {
      parent = fs.readFileSync(path.join(procRoot, parentPid, 'cmdline'), 'utf8').replaceAll('\0', ' ');
    } catch {}
    return {
      pid: Number(pid),
      managed: parent.includes('browser-supervisor.py'),
      disableGpu: args.includes('--disable-gpu'),
      swiftshader: args.includes(WEBGL_FLAG) || args.includes('--use-angle=swiftshader'),
    };
  } catch {
    return null;
  }
};

const PROBE_EXPRESSION = `(() => {
  const read = type => { try { return document.createElement('canvas').getContext(type); } catch { return null; } };
  const gl = read('webgl');
  const gl2 = read('webgl2');
  let renderer = '';
  if (gl) {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
  }
  for (const context of [gl, gl2]) context?.getExtension('WEBGL_lose_context')?.loseContext();
  return { webgl: Boolean(gl), webgl2: Boolean(gl2), renderer: renderer.slice(0, 160) };
})()`;

// A real context in a throwaway background tab is the only reliable signal: SystemInfo reports
// "unavailable_software" even when SwiftShader WebGL works.
export const probeWebgl = async ({ endpoint = '', timeoutMs = 8000 } = {}) => {
  const origin = resolveBrowserEndpoint(endpoint);
  let cdpUrl;
  try {
    const response = await fetch(`${origin}/json/version`, {
      signal: AbortSignal.timeout(Math.min(2000, timeoutMs)), redirect: 'error',
    });
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    cdpUrl = validateCdpUrl((await response.json())?.webSocketDebuggerUrl);
  } catch (error) {
    throw codedError(`CDP discovery failed: ${error.message}`, 'CDP_DISCOVERY_FAILED');
  }
  const client = new CdpClient(cdpUrl, undefined, { timeoutMs });
  let targetId = '';
  try {
    await client.connect();
    ({ targetId } = await client.call('Target.createTarget', { url: 'about:blank', background: true }));
    const { sessionId } = await client.call('Target.attachToTarget', { targetId, flatten: true });
    const { result, exceptionDetails } = await client.call('Runtime.evaluate',
      { expression: PROBE_EXPRESSION, returnByValue: true }, sessionId);
    if (exceptionDetails || typeof result?.value?.webgl !== 'boolean') {
      throw codedError('WebGL probe returned no result', 'WEBGL_PROBE_FAILED');
    }
    return { cdpUrl, ...result.value };
  } finally {
    if (targetId) await client.call('Target.closeTarget', { targetId }).catch(() => {});
    client.close();
  }
};

const runSudo = args => spawnSync('sudo', ['-n', ...args], { encoding: 'utf8', timeout: 10000 });

export const readSupervisorConfig = (configPath = SUPERVISOR_CONFIG) => {
  let source;
  try {
    source = fs.readFileSync(configPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw codedError('Chrome launch args are not managed by browser-supervisor here', 'WEBGL_BROWSER_UNMANAGED');
    }
    const result = runSudo(['cat', configPath]);
    if (result.status !== 0) throw codedError(`Cannot read ${configPath}`, 'WEBGL_CONFIG_UNAVAILABLE');
    source = result.stdout;
  }
  try {
    return JSON.parse(source);
  } catch {
    throw codedError(`${configPath} is not valid JSON`, 'WEBGL_CONFIG_INVALID');
  }
};

// Replaces the file atomically with the same owner and mode, as gem.sh does when it first writes it.
export const writeSupervisorConfig = (config, configPath = SUPERVISOR_CONFIG) => {
  const stat = fs.statSync(configPath);
  const mode = (stat.mode & 0o777).toString(8);
  const content = `${JSON.stringify(config, null, 2)}\n`;
  const sibling = path.join(path.dirname(configPath), `.${path.basename(configPath)}.webgl-${process.pid}`);
  try {
    fs.writeFileSync(sibling, content, { mode: stat.mode & 0o777 });
    fs.renameSync(sibling, configPath);
    return;
  } catch (error) {
    fs.rmSync(sibling, { force: true });
    if (!['EACCES', 'EPERM'].includes(error.code)) throw error;
  }
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'icb-webgl-'));
  try {
    const staged = path.join(stagingDir, 'config.json');
    fs.writeFileSync(staged, content);
    for (const args of [
      ['install', '-o', String(stat.uid), '-g', String(stat.gid), '-m', mode, staged, sibling],
      ['mv', '-f', sibling, configPath],
    ]) {
      const result = runSudo(args);
      if (result.status !== 0) {
        runSudo(['rm', '-f', sibling]);
        throw codedError(`sudo ${args[0]} failed: ${(result.stderr || result.error?.message || '').trim().slice(0, 200)}`,
          'WEBGL_CONFIG_WRITE_FAILED');
      }
    }
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
};

const stopBrowser = pid => {
  try {
    process.kill(pid, 'SIGTERM');
    return;
  } catch (error) {
    if (error.code === 'ESRCH') return;
    if (error.code !== 'EPERM') throw error;
  }
  if (runSudo(['kill', '-TERM', String(pid)]).status !== 0) {
    throw codedError(`Could not stop Chrome pid ${pid}`, 'WEBGL_RESTART_FAILED');
  }
};

// The supervisor rewrites the PID file only after the relaunched Chrome exposes CDP.
const waitForRelaunch = async ({ oldPid, endpoint, deadline, readFlags }) => {
  const origin = resolveBrowserEndpoint(endpoint);
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250));
    const flags = readFlags();
    if (!flags || flags.pid === oldPid) continue;
    try {
      const response = await fetch(`${origin}/json/version`, { signal: AbortSignal.timeout(1000) });
      if (response.status === 200 && (await response.json())?.webSocketDebuggerUrl) return flags;
    } catch {}
  }
  return null;
};

const IDLE_PAGE = /^(?:about:blank|chrome:\/\/|chrome-search:\/\/|chrome-untrusted:\/\/|devtools:\/\/)/u;

// Pages a restart would close; empty right after a sandbox restore, when Chrome only shows chrome://newtab.
const listBusyPages = async ({ endpoint, timeoutMs }) => {
  const response = await fetch(`${resolveBrowserEndpoint(endpoint)}/json/list`, {
    signal: AbortSignal.timeout(Math.max(1, Math.min(2000, timeoutMs))), redirect: 'error',
  });
  if (response.status !== 200) throw codedError(`/json/list returned HTTP ${response.status}`, 'CDP_DISCOVERY_FAILED');
  const targets = await response.json();
  return (Array.isArray(targets) ? targets : [])
    .filter(target => target.type === 'page' && !IDLE_PAGE.test(String(target.url ?? '')))
    .map(target => summarizePageUrl(target.url));
};

export const ensureWebgl = async ({
  action = 'check', ifIdle = false, projectRoot = '', endpoint = '', timeoutMs = 45000, deps = {},
} = {}) => {
  const use = {
    probe: probeWebgl, readFlags: readBrowserLaunchFlags, readConfig: readSupervisorConfig,
    writeConfig: writeSupervisorConfig, stopBrowser, waitForRelaunch, listBusyPages, ...deps,
  };
  resolveBrowserEndpoint(endpoint);
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const project = projectRoot ? detectProjectWebgl(projectRoot) : null;
  const base = { action, projectUsesWebgl: project ? project.usesWebgl : null, webglFiles: project?.files ?? [] };
  const finish = fields => ({ ...base, ...fields, elapsedMs: Date.now() - startedAt });
  const blocked = (code, error, extra = {}) => finish({ ok: false, status: 'blocked', code, error, ...extra });
  const report = probe => ({ available: probe.webgl, webgl2: probe.webgl2, renderer: probe.renderer, cdpUrl: probe.cdpUrl });
  const probeBudget = () => Math.max(1, Math.min(8000, deadline - Date.now()));

  // A project without WebGL never pays for a probe, let alone a Chrome restart.
  if (project && !project.usesWebgl) {
    return finish({ ok: true, status: 'not-needed', available: null, browserRestarted: false });
  }
  let before;
  try {
    before = await use.probe({ endpoint, timeoutMs: probeBudget() });
  } catch (error) {
    return blocked(error.code || 'WEBGL_PROBE_FAILED', error.message, {
      available: null, nextSteps: ['CDP is not usable: follow references/browser-recovery.md, not this script'],
    });
  }
  const flags = use.readFlags();
  if (before.webgl) {
    return finish({ ok: true, status: 'available', changed: false, browserRestarted: false, launchFlags: flags, ...report(before) });
  }
  if (action === 'check') {
    return finish({ ok: false, status: 'unavailable', launchFlags: flags, ...report(before), nextSteps: [ENABLE_STEP] });
  }

  const unverified = 'report WebGL rendering and screenshots as unverified; do not change business code to work around it';
  if (!flags?.managed) {
    return blocked('WEBGL_BROWSER_UNMANAGED', 'Chrome is not managed by browser-supervisor; its launch args cannot be changed here',
      { ...report(before), launchFlags: flags, nextSteps: [unverified] });
  }
  if (flags.swiftshader) {
    return blocked('WEBGL_UNAVAILABLE_WITH_SWIFTSHADER', 'Chrome already runs with SwiftShader and still has no WebGL context',
      { ...report(before), launchFlags: flags, nextSteps: [unverified] });
  }
  if (ifIdle) {
    let busyPages;
    try {
      busyPages = await use.listBusyPages({ endpoint, timeoutMs: probeBudget() });
    } catch (error) {
      busyPages = [`page list unavailable: ${error.message}`.slice(0, 200)];
    }
    if (busyPages.length) {
      return finish({
        ok: false, status: 'deferred', code: 'WEBGL_ENABLE_DEFERRED', launchFlags: flags, ...report(before),
        browserRestarted: false, busyPages: busyPages.slice(0, 5),
        error: 'Other pages are open in this Chrome; a restart would close them, so WebGL was not enabled',
        nextSteps: ['Close this turn\'s owned tab with pcsdk close, then retry pcsdk doctor when Chrome is idle. ' +
          'WebGL will be enabled automatically; do not close pages belonging to others'],
      });
    }
  }
  let configChanged = false;
  try {
    const config = use.readConfig();
    const args = config?.browser?.args;
    if (!Array.isArray(args)) throw codedError('browser-supervisor config has no browser.args list', 'WEBGL_CONFIG_INVALID');
    if (!args.includes(WEBGL_FLAG)) {
      config.browser.args = [...args, WEBGL_FLAG];
      use.writeConfig(config);
      configChanged = true;
    }
  } catch (error) {
    return blocked(error.code || 'WEBGL_CONFIG_WRITE_FAILED', error.message,
      { ...report(before), launchFlags: flags, nextSteps: [unverified] });
  }
  const restartBudgetMs = Math.max(0, deadline - Date.now());
  try {
    use.stopBrowser(flags.pid);
  } catch (error) {
    return blocked(error.code || 'WEBGL_RESTART_FAILED', error.message,
      { ...report(before), configChanged, launchFlags: flags, nextSteps: [unverified] });
  }
  const relaunched = await use.waitForRelaunch({ oldPid: flags.pid, endpoint, deadline, readFlags: use.readFlags });
  if (!relaunched) {
    return blocked('WEBGL_RESTART_TIMEOUT', `Chrome did not come back within ${restartBudgetMs}ms`, {
      configChanged, browserRestarted: false, restartBudgetMs, previousCdpUrl: before.cdpUrl,
      nextSteps: ['do not stop Chrome again: run probe-browser-health.mjs --diagnostics once and follow references/browser-recovery.md'],
    });
  }
  let after;
  try {
    after = await use.probe({ endpoint, timeoutMs: probeBudget() });
  } catch (error) {
    return blocked(error.code || 'WEBGL_PROBE_FAILED', error.message, {
      configChanged, browserRestarted: true, restartBudgetMs, previousCdpUrl: before.cdpUrl, launchFlags: relaunched,
      nextSteps: ['follow references/browser-recovery.md', REBUILD_STEP],
    });
  }
  return finish({
    ok: after.webgl, status: after.webgl ? 'enabled' : 'blocked',
    ...(after.webgl ? {} : { code: 'WEBGL_STILL_UNAVAILABLE' }),
    changed: true, configChanged, browserRestarted: true, restartBudgetMs,
    previousCdpUrl: before.cdpUrl, addressChanged: before.cdpUrl !== after.cdpUrl, launchFlags: relaunched,
    ...report(after), nextSteps: after.webgl ? [REBUILD_STEP] : [REBUILD_STEP, unverified],
  });
};
