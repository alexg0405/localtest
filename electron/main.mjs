// Roomside's desktop app: a window onto Roomside's own local server, the one `npm run dev` starts, so everything works
// as it does in the browser, Claude included, plus an overlay that keeps a compact window on top of your call.
// It runs the server from your Roomside folder (with your .env and résumé), or uses the one already running.
import { app, BrowserWindow, dialog, ipcMain, screen, session, shell } from 'electron';
import { fork } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOMSIDE = 'http://127.0.0.1:5173';   // vite.config.ts serves here, with strictPort
const PACKAGE = 'roomside-interview-copilot';
const ALLOWED = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write']);   // the microphone, and copying answers

let win = null;
let server = null;    // the server this app started, if it did
let overlay = null;   // the window's bounds before it became an overlay, while it is one
let quitting = false;

const settingsFile = () => join(app.getPath('userData'), 'settings.json');
function settings() { try { return JSON.parse(readFileSync(settingsFile(), 'utf8')); } catch { return {}; } }
function saveSettings(change) {
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify({ ...settings(), ...change }, null, 2));
}

const isRoomside = folder => { try { return JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).name === PACKAGE; } catch { return false; } };

/** Your Roomside folder: this one when run with `npm run app`, the one you chose, or a usual place for it. */
function roomsideFolder() {
  const home = homedir();
  const guesses = ['localtest', 'roomside', 'Roomside', join('Documents', 'roomside'), join('Documents', 'Roomside'), join('Desktop', 'roomside'), join('Desktop', 'Roomside')];
  const candidates = [app.isPackaged ? null : app.getAppPath(), process.env.ROOMSIDE_DIR, settings().folder,
    process.env.PORTABLE_EXECUTABLE_DIR, dirname(app.getPath('exe')), ...guesses.map(name => join(home, name))];   // the portable .exe, kept in the folder
  return candidates.find(folder => folder && isRoomside(folder)) ?? null;
}

/** Whether port 5173 answers, and whether it's Roomside. */
async function probe() {
  try {
    const response = await fetch(`${ROOMSIDE}/`, { signal: AbortSignal.timeout(2000) });
    return (await response.text()).includes('<title>Roomside') ? 'roomside' : 'other';
  } catch { return 'free'; }
}

/** Starts Roomside's server from the folder, with Electron's own Node, so this app needs no Node.js of its own. */
function startServer(folder) {
  return new Promise((resolve, reject) => {
    const log = join(app.getPath('userData'), 'server.log');
    mkdirSync(dirname(log), { recursive: true });
    const out = createWriteStream(log);
    // ELECTRON_RUN_AS_NODE also reaches what the server starts with this same program (server/claude-code-bridge.ts).
    const child = fork(join(here, 'server.mjs'), [folder], { cwd: folder, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let tail = '';
    child.stdout.pipe(out);
    child.stderr.on('data', chunk => { out.write(chunk); tail = (tail + chunk).slice(-4000); });
    child.on('message', message => {
      if (message?.ready) { server = child; resolve(); }
      else if (message?.error) reject(new Error(message.error));
    });
    child.on('exit', code => {
      const reason = tail.trim().split('\n').pop() || `it stopped (exit code ${code})`;
      if (server === child) {   // it was running: back to the start page, to restart it
        server = null;
        if (win && !quitting) void win.loadFile(join(here, 'start.html')).then(() => status('error', { message: `Roomside's server stopped: ${reason} Press Try again to restart it.` }));
      }
      reject(new Error(reason));
    });
  });
}

function status(state, extra = {}) { win?.webContents.send('status', { state, log: join(app.getPath('userData'), 'server.log'), ...extra }); }

let connecting = false;
async function connect() {
  if (connecting || !win) return;
  connecting = true;
  try {
    status('starting');
    const port = await probe();
    if (port === 'roomside') return void await win.loadURL(`${ROOMSIDE}/`);   // already running (npm start, or the roomside command)
    if (port === 'other') return status('error', { message: 'Something else is using port 5173, where Roomside runs. Close it, then press Try again.' });
    const folder = roomsideFolder();
    if (!folder) return status('folder');
    if (!existsSync(join(folder, 'node_modules', 'vite'))) {
      return status('error', { folder, message: `Roomside's packages aren't installed in ${folder}. Double-click run.cmd (Windows) or run.command (Mac) there once, or run npm install, then press Try again.` });
    }
    await startServer(folder);
    await win.loadURL(`${ROOMSIDE}/`);
  } catch (error) {
    status('error', { message: `Roomside's server didn't start: ${error instanceof Error ? error.message : error}` });
  } finally { connecting = false; }
}

/** Where the overlay goes: where you last left it, or the top right of the screen the window is on. */
function overlayBounds() {
  const saved = settings().overlayBounds;
  const area = screen.getDisplayMatching(saved ?? win.getBounds()).workArea;
  const fits = saved && saved.x >= area.x && saved.y >= area.y && saved.x + saved.width <= area.x + area.width && saved.y + saved.height <= area.y + area.height;
  if (fits) return saved;
  const width = 420, height = Math.min(720, area.height - 40);
  return { x: area.x + area.width - width - 20, y: area.y + 20, width, height };
}

function setOverlay(on) {
  if (on && !overlay) {
    overlay = win.getBounds();
    win.setAlwaysOnTop(true, 'floating');
    win.setBounds(overlayBounds());
  } else if (!on && overlay) {
    saveSettings({ overlayBounds: win.getBounds() });
    win.setAlwaysOnTop(false);
    win.setBounds(overlay);
    overlay = null;
  }
  return overlay !== null;
}

// Only this window's own pages talk to the app: its start page, and Roomside's.
const ours = event => event.sender === win?.webContents && /^(file:|http:\/\/127\.0\.0\.1:5173\/)/.test(event.senderFrame?.url ?? '');
ipcMain.handle('overlay:get', event => ours(event) && overlay !== null);
ipcMain.handle('overlay:set', (event, on) => ours(event) ? setOverlay(Boolean(on)) : false);
ipcMain.handle('connect', event => { if (ours(event)) void connect(); });
ipcMain.handle('folder:choose', async event => {
  if (!ours(event)) return;
  const picked = await dialog.showOpenDialog(win, { title: 'Choose your Roomside folder', properties: ['openDirectory'] });
  const folder = picked.filePaths[0];
  if (picked.canceled || !folder) return;
  if (!isRoomside(folder)) return status('folder', { message: `${folder} isn't a Roomside folder. Choose the folder you downloaded or cloned Roomside into: the one with run.cmd and package.json.` });
  saveSettings({ folder });
  void connect();
});

function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 900, minWidth: 360, minHeight: 420, title: 'Roomside', backgroundColor: '#f7f7f4', show: false,
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  // Interview Lab, Translate, and other links open in your browser, where its speech recognition works too.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${ROOMSIDE}/`) || url.startsWith('file:')) return;
    event.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });
  win.on('closed', () => { win = null; overlay = null; });
  void win.loadFile(join(here, 'start.html')).then(connect);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    const local = url => (url ?? '').startsWith(ROOMSIDE);
    session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) => callback(ALLOWED.has(permission) && local(details.requestingUrl)));
    session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) => ALLOWED.has(permission) && local(origin));
    createWindow();
  });
  app.on('activate', () => { if (!win) createWindow(); });   // macOS: the Dock icon reopens the window
  app.on('window-all-closed', () => app.quit());
  // Closing the IPC channel tells the server to shut down cleanly (electron/server.mjs).
  app.on('before-quit', () => { quitting = true; server?.disconnect(); });
}
