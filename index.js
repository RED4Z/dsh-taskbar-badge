// Host half of the DSH taskbar badge plugin.
// It owns a persistent Windows helper and exposes one authenticated route
// through which the browser half reports aggregate session status.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export const inject = ['webServer'];

const ROUTE = '/__dsh-taskbar-badge/report';
const PACKAGE_BIN = fileURLToPath(new URL('./bin/', import.meta.url));
const STATUS_FILE = path.join(tmpdir(), 'dsh-taskbar-badge-status.json');
const MAX_BODY_BYTES = 4096;

// Workspace files carry a Low mandatory integrity label on this host, and a
// process launched from a Low-labelled executable cannot call the taskbar APIs.
// Copy the helper into the user's normal LocalAppData on activation and launch
// that copy, which inherits a normal integrity level.
function deployHelper() {
  const sourceExe = path.join(PACKAGE_BIN, 'DshTaskbarBadge.exe');
  const sourceIcons = path.join(PACKAGE_BIN, 'icons');
  const stat = statSync(sourceExe);
  const build = `${stat.size}-${Math.trunc(stat.mtimeMs)}`;
  const deployRoot = path.join(
    process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '.', 'AppData', 'Local'),
    'dsh-taskbar-badge',
  );
  const runtimeDir = path.join(deployRoot, `runtime-${build}`);
  const targetExe = path.join(runtimeDir, 'DshTaskbarBadge.exe');
  const targetIcons = path.join(runtimeDir, 'icons');
  mkdirSync(runtimeDir, { recursive: true });
  if (!existsSync(targetExe) || statSync(targetExe).size !== stat.size) {
    cpSync(sourceExe, targetExe);
  }
  if (!existsSync(targetIcons)) {
    cpSync(sourceIcons, targetIcons, { recursive: true });
  }
  // Remove runtimes deployed by earlier builds. An older helper still exiting
  // may briefly lock its folder; in that case leave it for the next start.
  try {
    for (const entry of readdirSync(deployRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('runtime-') && entry.name !== path.basename(runtimeDir)) {
        try { rmSync(path.join(deployRoot, entry.name), { recursive: true, force: true }); } catch { /* locked or already gone */ }
      }
    }
  } catch { /* pruning is best-effort */ }
  return targetExe;
}

export function normalizeCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(999, Math.trunc(n));
}

/** Translate aggregate counts into the helper command. Orange (needs confirmation) wins. */
export function badgeCommand(state) {
  const pending = normalizeCount(state?.pending);
  const completed = normalizeCount(state?.completed);
  if (pending > 0) return `set orange ${pending}`;
  if (completed > 0) return `set green ${completed}`;
  return 'clear';
}

function sendJson(response, status, body) {
  if (response.headersSent) return;
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  response.end(JSON.stringify(body));
}

export function apply(ctx) {
  let child = null;
  let disposed = false;
  let lastCommand = '';
  let lastState = { pending: 0, completed: 0 };
  let lastAck = null;
  let lastError = null;
  let retryTimer = null;
  let statusWrites = 0;
  let helperPath = null;

  function writeStatus() {
    statusWrites += 1;
    try {
      writeFileSync(STATUS_FILE, JSON.stringify({
        at: new Date().toISOString(),
        writes: statusWrites,
        hostPid: process.pid,
        target: process.execPath,
        helperPath,
        platform: process.platform,
        state: lastState,
        command: lastCommand,
        helper: lastAck,
        error: lastError,
      }, null, 2));
    } catch {
      // Diagnostics are best-effort and never affect the badge.
    }
  }

  function hasDesiredBadge() {
    return lastState.pending > 0 || lastState.completed > 0;
  }

  function scheduleRetry() {
    if (disposed || retryTimer !== null || !hasDesiredBadge() || process.platform !== 'win32') return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (disposed) return;
      const command = desiredCommand();
      lastCommand = '';
      sendCommand(command);
    }, 2500);
    retryTimer.unref?.();
  }

  function desiredCommand() {
    return badgeCommand(lastState);
  }

  function ensureChild() {
    if (disposed || process.platform !== 'win32') return null;
    if (child !== null && child.exitCode === null && !child.killed) return child;
    if (helperPath === null) {
      try {
        helperPath = deployHelper();
      } catch (error) {
        lastError = `deploy failed: ${error?.message || error}`;
        writeStatus();
        scheduleRetry();
        return null;
      }
    }
    // Pass only what the helper needs; do not hand it the host's full environment.
    const childEnv = { DSH_TASKBAR_BADGE_TARGET: process.execPath };
    for (const key of ['SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PATH']) {
      if (process.env[key] !== undefined) childEnv[key] = process.env[key];
    }
    const spawned = spawn(helperPath, [], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv,
    });
    child = spawned;
    lastAck = null;
    lastError = null;

    const lines = readline.createInterface({ input: spawned.stdout });
    lines.on('line', (line) => {
      if (spawned !== child) return;
      let ack = line;
      try { ack = JSON.parse(line); } catch { /* keep raw line */ }
      lastAck = ack;
      if (ack && typeof ack === 'object' && (!ack.ok || (ack.color !== 'none' && ack.windows < 1))) {
        lastError = ack.error || 'helper could not find the DSH taskbar window';
        lastCommand = '';
        scheduleRetry();
      } else {
        lastError = null;
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
      }
      writeStatus();
    });
    let stderrText = '';
    spawned.stderr.setEncoding('utf8');
    spawned.stderr.on('data', (chunk) => {
      stderrText = (stderrText + chunk).slice(-4000);
      lastError = stderrText.trim() || lastError;
    });
    spawned.stdin.on('error', (error) => {
      if (spawned !== child) return;
      lastError = `helper stdin error: ${error?.message || error}`;
      lastCommand = '';
      writeStatus();
      scheduleRetry();
    });
    spawned.on('error', (error) => {
      lastError = String(error?.stack || error);
      if (spawned === child) child = null;
      lastCommand = '';
      writeStatus();
      scheduleRetry();
    });
    spawned.on('exit', (code, signal) => {
      if (spawned === child) child = null;
      if (disposed) return;
      if (code !== 0 || hasDesiredBadge()) {
        lastError = `helper exited code=${code} signal=${signal}`;
        lastCommand = '';
        writeStatus();
        scheduleRetry();
      }
    });
    return spawned;
  }

  function sendCommand(command) {
    if (process.platform !== 'win32') {
      lastError = 'taskbar overlay is only available on Windows';
      writeStatus();
      return;
    }
    if (command === 'clear') {
      if (child !== null && child.exitCode === null && !child.killed) {
        try { child.stdin.write('clear\n'); } catch (error) { lastError = String(error); }
      }
      writeStatus();
      return;
    }
    const running = ensureChild();
    if (running === null) {
      scheduleRetry();
      writeStatus();
      return;
    }
    try {
      running.stdin.write(command + '\n');
    } catch (error) {
      lastError = String(error);
      child = null;
      lastCommand = '';
      scheduleRetry();
    }
    writeStatus();
  }

  function applyState(pendingInput, completedInput) {
    const pending = normalizeCount(pendingInput);
    const completed = normalizeCount(completedInput);
    lastState = { pending, completed };
    const command = desiredCommand();
    if (command === lastCommand) {
      writeStatus();
      return;
    }
    lastCommand = command;
    sendCommand(command);
  }

  function shutdown() {
    disposed = true;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    const current = child;
    child = null;
    if (current === null) return;
    try { current.stdin.write('clear\n'); } catch { /* ignore */ }
    try { current.stdin.end(); } catch { /* ignore */ }
    const killer = setTimeout(() => {
      try { if (current.exitCode === null) current.kill(); } catch { /* ignore */ }
    }, 500);
    killer.unref?.();
  }

  function handle(request, response, peer) {
    if (peer?.principal?.kind !== 'owner') {
      sendJson(response, 403, { ok: false, error: 'owner access required' });
      return;
    }
    if (request.method !== 'POST') {
      response.setHeader('allow', 'POST');
      sendJson(response, 405, { ok: false, error: 'method not allowed' });
      return;
    }
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (tooLarge) {
        sendJson(response, 413, { ok: false, error: 'payload too large' });
        return;
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        sendJson(response, 400, { ok: false, error: 'invalid JSON' });
        return;
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(response, 400, { ok: false, error: 'object body required' });
        return;
      }
      applyState(body.pending, body.completed);
      sendJson(response, 200, {
        ok: true,
        supported: process.platform === 'win32',
        state: lastState,
      });
    });
    request.on('error', () => {
      sendJson(response, 400, { ok: false, error: 'request failed' });
    });
  }

  ctx.effect(() => {
    const unregister = ctx.webServer.register({
      kind: 'exact',
      path: ROUTE,
      auth: 'required',
      handler: handle,
    });
    writeStatus();
    return () => {
      unregister();
      shutdown();
    };
  }, 'taskbar-badge: authenticated report route and Windows helper');
}
