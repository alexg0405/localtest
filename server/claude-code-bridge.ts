// Dev-server bridge that answers through the Claude Code CLI signed in with your Claude subscription, so no API key is
// needed. Claude Code runs with every tool disabled, in an empty directory, and only for requests from this page.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import type { Plugin } from 'vite';
import { isClaudeModel, type ClaudeModel } from '../src/claude';
import { isLocalRequest, readBody } from './http';

export type BridgeEvent = { text: string } | { error: string } | { done: true };

const isExecutable = (path: string) => { try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; } };
const newestFirst = (a: string, b: string) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { const difference = (y[i] ?? 0) - (x[i] ?? 0); if (difference) return difference; } return 0; };

// The folders in a version's folder: newer desktop apps keep Claude Code a level down (<version>/<build>/claude.app).
const builds = (folder: string) => { try { return readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory() && entry.name !== 'claude.app').map(entry => join(folder, entry.name)); } catch { return []; } };

/**
 * Finds Claude Code: $CLAUDE_BIN, then `claude` on PATH, then where its installers put it, then the newest copy bundled
 * with the Claude desktop app. On Windows the names are claude.exe (the native installer) and claude.cmd (npm).
 */
export function findClaudeBinary(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform: NodeJS.Platform = process.platform): string | null {
  if (env.CLAUDE_BIN) return isExecutable(env.CLAUDE_BIN) ? env.CLAUDE_BIN : null;
  const windows = platform === 'win32';
  const names = windows ? ['claude.exe', 'claude.cmd'] : ['claude'];
  for (const directory of (env.PATH ?? env.Path ?? '').split(windows ? ';' : ':')) for (const name of names) if (directory && isExecutable(join(directory, name))) return join(directory, name);
  const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
  const installed = windows ? [join(home, '.local', 'bin', 'claude.exe'), join(appData, 'npm', 'claude.cmd')] : [join(home, '.local', 'bin', 'claude')];
  for (const candidate of installed) if (isExecutable(candidate)) return candidate;
  const bundled = windows ? join(appData, 'Claude', 'claude-code') : join(home, 'Library', 'Application Support', 'Claude', 'claude-code');
  const versions = existsSync(bundled) ? readdirSync(bundled).filter(name => /^\d+(\.\d+)*$/.test(name)).sort(newestFirst) : [];
  for (const version of versions) {
    const folder = join(bundled, version);
    for (const base of [folder, ...builds(folder)]) { const candidate = windows ? join(base, 'claude.exe') : join(base, 'claude.app', 'Contents', 'MacOS', 'claude'); if (isExecutable(candidate)) return candidate; }
  }
  return null;
}

/**
 * How to run a Claude Code binary. Node can't start npm's claude.cmd shim without a shell, and a shell would mangle the
 * system prompt, so run what the shim runs: its script with this Node, or its .exe.
 */
export function claudeCommand(binary: string, read = (file: string) => readFileSync(file, 'utf8')): { command: string; args: string[] } {
  if (!/\.(cmd|bat)$/i.test(binary)) return { command: binary, args: [] };
  let shim = ''; try { shim = read(binary); } catch { /* reported when it fails to start */ }
  // npm's shims end with:  "%_prog%"  "%dp0%\node_modules\@anthropic-ai\claude-code\cli.js" %*
  const target = [...shim.matchAll(/"%~?dp0%?\\([^"%]+)"/gi)].map(match => match[1]).filter(file => !/(^|\\)node(\.exe)?$/i.test(file)).pop();
  if (!target) return { command: binary, args: [] };
  const file = win32.join(win32.dirname(binary), target);
  return /\.exe$/i.test(file) ? { command: file, args: [] } : { command: process.execPath, args: [file] };
}

const unixKeys = ['HOME', 'USER', 'LOGNAME', 'PATH', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL'];
// Windows programs need these to find the user's profile (where Claude Code keeps its login), system folders, and Git Bash.
const windowsKeys = ['PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData',
  'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'TEMP', 'TMP', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'OS', 'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS', 'CLAUDE_CODE_GIT_BASH_PATH'];
// The desktop app runs this server with its own program as Node (electron/main.mjs), so process.execPath is that program:
// npm's claude.cmd script (claudeCommand) needs this to run with it as Node too.
const appKeys = ['ELECTRON_RUN_AS_NODE'];

/** Only what the CLI needs. No API keys, so it answers with the subscription login, and no variables from other Claude sessions. */
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  for (const key of [...unixKeys, ...windowsKeys, ...appKeys]) if (env[key]) result[key] = env[key];
  return result;
}

// Thinking delayed the first word of a behavioral answer by about 5 seconds, and interview answers do not need it.
const noThinking = JSON.stringify({ alwaysThinkingEnabled: false });

/**
 * One answer: print mode with token streaming, no tools, no MCP servers, nothing saved, no thinking, and none of your own
 * Claude Code setup (CLAUDE.md, hooks, plugins, skills). The prompt arrives on stdin as a stream-json message, so the
 * process can start before the question does.
 */
export const claudeArgs = (model: ClaudeModel, system: string) => [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', model, '--system-prompt', system,
  '--tools', '', '--strict-mcp-config', '--safe-mode', '--settings', noThinking, '--no-session-persistence', ...(model === 'claude-haiku-4-5' ? [] : ['--effort', 'low']),
];

/** The prompt as Claude Code's stream-json input: a single user message. */
export const inputLine = (prompt: string) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } })}\n`;

/** Starts Claude Code for one answer. It boots right away, then waits on stdin for the prompt. */
export function startClaude(binary: string, model: ClaudeModel, system: string, cwd: string): ChildProcessWithoutNullStreams {
  const { command, args } = claudeCommand(binary);
  const child = spawn(command, [...args, ...claudeArgs(model, system)], { cwd, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.on('error', () => undefined); // streamAnswer reports errors; this keeps a process nobody is using yet from crashing the dev server.
  child.stdin.on('error', () => undefined);
  return child;
}

// Asks the system too: on Windows a process can be gone a moment before Node hears that it exited.
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
const running = (child: ChildProcessWithoutNullStreams) => child.pid !== undefined && child.exitCode === null && child.signalCode === null && !child.killed && alive(child.pid);

/** Keeps one Claude Code process booted and waiting for the next question, so answers skip its startup. */
export class WarmClaude {
  private waiting: { key: string; child: ChildProcessWithoutNullStreams; since: number } | null = null; private closed = false;
  private refresh: NodeJS.Timeout | null = null;
  constructor(private cwd: string, private maxIdleMs = 10 * 60_000) {}

  private ready(key: string) { const waiting = this.waiting; return !!waiting && waiting.key === key && running(waiting.child) && Date.now() - waiting.since < this.maxIdleMs; }

  /** Starts a process for the next answer unless a matching one is already waiting. */
  prepare(binary: string, model: ClaudeModel, system: string) {
    const key = JSON.stringify([binary, model, system]); if (this.closed || this.ready(key)) return;
    this.waiting?.child.kill();
    this.waiting = { key, child: startClaude(binary, model, system, this.cwd), since: Date.now() };
    // Swap in a fresh process shortly before this one counts as stale, so a quiet stretch of the interview (a long coding
    // question, or opening Roomside early) does not leave the next answer waiting for Claude Code to start.
    if (this.refresh) clearTimeout(this.refresh);
    this.refresh = setTimeout(() => { if (this.waiting?.key !== key) return; this.waiting.child.kill(); this.waiting = null; this.prepare(binary, model, system); }, Math.max(50, this.maxIdleMs - Math.min(30_000, this.maxIdleMs / 10)));
    this.refresh.unref();
  }

  /** The waiting process when it was started the same way, otherwise a new one. Either way, the next one starts now. */
  take(binary: string, model: ClaudeModel, system: string) {
    const key = JSON.stringify([binary, model, system]);
    const child = this.ready(key) ? this.waiting!.child : startClaude(binary, model, system, this.cwd);
    if (this.waiting?.child === child) this.waiting = null;
    this.prepare(binary, model, system);
    return child;
  }

  close() { this.closed = true; if (this.refresh) clearTimeout(this.refresh); this.waiting?.child.kill(); this.waiting = null; }
}

const friendlyError = (message: string) => /not logged in|\/login/i.test(message) ? 'Claude Code is not signed in to your Claude subscription. Run `claude auth login` once, then try again.' : message;

/** Maps one line of Claude Code's stream-json output to bridge events. */
export function translateLine(line: string, state: { streamed: boolean }): BridgeEvent[] {
  let message: any; try { message = JSON.parse(line); } catch { return []; }
  const event = message?.type === 'stream_event' ? message.event : null;
  if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && event.delta.text) { state.streamed = true; return [{ text: event.delta.text }]; }
  if (message?.type !== 'result') return [];
  if (message.is_error) return [{ error: friendlyError(String(message.result || message.subtype || 'Claude Code reported an error.')) }];
  // If token streaming was unavailable, the whole answer arrives with the result.
  return !state.streamed && typeof message.result === 'string' && message.result ? [{ text: message.result }, { done: true }] : [{ done: true }];
}

/** Sends the prompt to a started Claude Code process and reports events until it finishes. Aborting stops the process. */
export function streamAnswer(options: { child: ChildProcessWithoutNullStreams; prompt: string; signal?: AbortSignal; timeoutMs?: number; onEvent: (event: BridgeEvent) => void }) {
  const { child } = options;
  return new Promise<void>(resolve => {
    if (options.signal?.aborted) { child.kill('SIGTERM'); resolve(); return; }
    const state = { streamed: false }; let buffer = ''; let stderr = ''; let finished = false;
    const finish = (event?: BridgeEvent) => {
      if (finished) return; finished = true; clearTimeout(timer); options.signal?.removeEventListener('abort', abort);
      if (event) options.onEvent(event);
      if (child.exitCode === null) child.kill('SIGTERM');
      resolve();
    };
    const emit = (events: BridgeEvent[]) => { for (const event of events) { if ('text' in event) { if (!finished) options.onEvent(event); } else finish(event); } };
    const abort = () => finish();
    const timer = setTimeout(() => finish({ error: 'Claude Code took too long to answer. Try again.' }), options.timeoutMs ?? 120_000);
    options.signal?.addEventListener('abort', abort);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { buffer += chunk; const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''; for (const line of lines) emit(translateLine(line, state)); });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
    child.on('error', error => finish({ error: `Could not start Claude Code: ${error.message}` }));
    child.on('close', code => { if (buffer.trim()) emit(translateLine(buffer, state)); finish(code === 0 ? { done: true } : { error: friendlyError(stderr.trim().split('\n').pop() || `Claude Code stopped unexpectedly (exit code ${code}).`) }); });
    child.stdin.on('error', () => undefined); child.stdin.end(inputLine(options.prompt)); // Ending stdin makes it exit after this answer.
  });
}

function authStatus(binary: string, cwd: string) {
  return new Promise<{ loggedIn: boolean; authMethod?: string }>(resolve => {
    const { command, args } = claudeCommand(binary);
    execFile(command, [...args, 'auth', 'status', '--json'], { cwd, env: childEnv(), timeout: 15_000, windowsHide: true }, (_error, stdout) => {
      try { const status = JSON.parse(stdout); resolve({ loggedIn: status.loggedIn === true, authMethod: status.authMethod }); } catch { resolve({ loggedIn: false }); }
    });
  });
}

async function handle(req: IncomingMessage, res: ServerResponse, cwd: string, claude: WarmClaude) {
  const reply = (status: number, body: object) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (!isLocalRequest(req.headers, req.socket.remoteAddress)) return reply(403, { error: 'Only the Roomside page on this computer can use the Claude Code bridge.' });
  const binary = findClaudeBinary(); const path = (req.url ?? '/').split('?')[0];
  if (req.method === 'GET' && path === '/status') return reply(200, binary ? { available: true, ...(await authStatus(binary, cwd)) } : { available: false, loggedIn: false });
  // The page asks for a process ahead of the first question, so that answer skips Claude Code's startup too.
  if (req.method === 'POST' && path === '/warm' && binary && String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    let body: any; try { body = JSON.parse(await readBody(req, 16_000)); } catch { return reply(400, { error: 'Invalid request.' }); }
    if (!isClaudeModel(body?.model) || typeof body.system !== 'string' || body.system.length > 8000) return reply(400, { error: 'Invalid request.' });
    claude.prepare(binary, body.model, body.system); res.writeHead(204); res.end(); return;
  }
  if (req.method !== 'POST' || path !== '/') return reply(404, { error: 'Not found.' });
  if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return reply(415, { error: 'Send JSON.' });
  if (!binary) return reply(503, { error: 'Claude Code was not found. Install the Claude desktop app or Claude Code, or set CLAUDE_BIN to its path.' });
  let body: any; try { body = JSON.parse(await readBody(req, 1_000_000)); } catch { return reply(400, { error: 'Invalid request.' }); }
  const { model, system, prompt, warm } = body ?? {};
  if (!isClaudeModel(model) || typeof system !== 'string' || typeof prompt !== 'string' || !prompt.trim() || system.length > 8000 || prompt.length > 120_000 || (warm !== undefined && typeof warm !== 'boolean')) return reply(400, { error: 'Invalid request.' });
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache' });
  const controller = new AbortController(); res.on('close', () => controller.abort()); // The page moved on to another question.
  // One-off requests (warm: false, such as labeling speakers) get their own process and leave the waiting one for the next answer.
  const child = warm === false ? startClaude(binary, model, system, cwd) : claude.take(binary, model, system);
  await streamAnswer({ child, prompt, signal: controller.signal, onEvent: event => { if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`); } });
  if (!res.writableEnded) res.end();
}

/** Serves POST /api/claude-code (streams NDJSON answer events), POST /api/claude-code/warm, and GET /api/claude-code/status during `npm run dev`. */
export function claudeCodeBridge(): Plugin {
  return {
    name: 'roomside-claude-code-bridge',
    apply: 'serve',
    configureServer(server) {
      const cwd = join(tmpdir(), 'roomside-claude-code'); mkdirSync(cwd, { recursive: true });
      const claude = new WarmClaude(cwd); server.httpServer?.on('close', () => claude.close());
      server.middlewares.use('/api/claude-code', (req, res) => { handle(req, res, cwd, claude).catch(() => { if (!res.headersSent) { res.statusCode = 500; res.end(); } else res.end(); }); });
    },
  };
}
