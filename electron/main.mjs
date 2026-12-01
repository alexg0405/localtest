// Roomside's desktop app: a window onto Roomside's own local server, the one `npm run dev` starts, so everything works
// as it does in the browser, Claude included, plus an overlay: a compact window over your call that you can make
// see-through, pin on top, and let clicks pass through. It runs the server from your Roomside folder (with your .env
// and résumé), or uses the one already running.
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, session, shell } from 'electron';
import { fork } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { changeLook, placeOverlay } from './overlay.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const mac = process.platform === 'darwin';
// ROOMSIDE_PORT and ROOMSIDE_USER_DATA run a second copy beside yours (to try a change), or Roomside on another port.
const PORT = Number(process.env.ROOMSIDE_PORT) || 5173;   // vite.config.ts serves 5173, with strictPort
const ROOMSIDE = `http://127.0.0.1:${PORT}`;
const PACKAGE = 'roomside-interview-copilot';
const ALLOWED = new Set(['media', 'clipboard-read', 'clipboard-sanitized-write']);   // the microphone, and copying answers
if (process.env.ROOMSIDE_USER_DATA) app.setPath('userData', process.env.ROOMSIDE_USER_DATA);

let win = null;
let server = null;      // the server this app started, if it did
let overlay = null;     // the window's bounds before it became the overlay, while it is one
let hovering = false;   // the pointer is on the overlay's top bar, which stays clickable when clicks pass through
let fading = null;
let quitting = false;

const settingsFile = () => join(app.getPath('userData'), 'settings.json');
function settings() { try { return JSON.parse(readFileSync(settingsFile(), 'utf8')); } catch { return {}; } }
function saveSettings(change) {
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify({ ...settings(), ...change }, null, 2));
}

// How see-through the overlay is and whether it's pinned on top, kept between sessions. Click-through starts off
// every time the overlay opens, so it never opens in a state you can't click.
let look = changeLook({ opacity: 0.9, pinned: true, clickThrough: false }, { ...settings().overlayLook, clickThrough: false });

const isRoomside = folder => { try { return JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).name === PACKAGE; } catch { return false; } };

/** Your Roomside folder: this one when run with `npm run app`, the one you chose, or a usual place for it. */
function roomsideFolder() {
  const home = homedir();
  const guesses = ['localtest', 'roomside', 'Roomside', join('Documents', 'roomside'), join('Documents', 'Roomside'), join('Desktop', 'roomside'), join('Desktop', 'Roomside')];
  const candidates = [app.isPackaged ? null : app.getAppPath(), process.env.ROOMSIDE_DIR, settings().folder,
    process.env.PORTABLE_EXECUTABLE_DIR, dirname(app.getPath('exe')), ...guesses.map(name => join(home, name))];   // the portable .exe, kept in the folder
  return candidates.find(folder => folder && isRoomside(folder)) ?? null;
}

/** Whether Roomside's port answers, and whether it's Roomside. */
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
    const child = fork(join(here, 'server.mjs'), [folder, String(PORT)], { cwd: folder, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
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
        if (win && !quitting) { setOverlay(false); void win.loadFile(join(here, 'start.html')).then(() => status('error', { message: `Roomside's server stopped: ${reason} Press Try again to restart it.` })); }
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
    if (port === 'other') return status('error', { message: `Something else is using port ${PORT}, where Roomside runs. Close it, then press Try again.` });
    if (port === 'free') {   // otherwise it's already running (npm start, or the roomside command)
      const folder = roomsideFolder();
      if (!folder) return status('folder');
      if (!existsSync(join(folder, 'node_modules', 'vite'))) {
        return status('error', { folder, message: `Roomside's packages aren't installed in ${folder}. Double-click run.cmd (Windows) or run.command (Mac) there once, or run npm install, then press Try again.` });
      }
      await startServer(folder);
    }
    await win.loadURL(`${ROOMSIDE}/`);
    if (settings().overlayOn) setOverlay(true);   // it opens as you left it
  } catch (error) {
    status('error', { message: `Roomside's server didn't start: ${error instanceof Error ? error.message : error}` });
  } finally { connecting = false; }
}

// The overlay

const overlayState = () => ({ on: overlay !== null, ...look });
const announce = () => win?.webContents.send('overlay', overlayState());

/** Eases the window's opacity to a value over a few frames, so the overlay fades in and out instead of jumping. */
function fadeTo(target) {
  clearInterval(fading);
  const start = win.getOpacity();
  let frame = 0;
  fading = setInterval(() => {
    frame += 1;
    win?.setOpacity(start + (target - start) * Math.min(1, frame / 8));
    if (frame >= 8 || !win) clearInterval(fading);
  }, 16);
}

function passClicks() { win?.setIgnoreMouseEvents(overlay !== null && look.clickThrough && !hovering, { forward: true }); }

// While the overlay is on, these work from any app: you can't click an overlay that lets clicks through.
const SHORTCUTS = {
  'CommandOrControl+Shift+O': () => setOverlay(false),
  'CommandOrControl+Shift+X': () => updateLook({ clickThrough: !look.clickThrough }),
};
function shortcuts(on) {
  for (const [keys, action] of Object.entries(SHORTCUTS)) {
    if (!on) globalShortcut.unregister(keys);
    else if (!globalShortcut.isRegistered(keys)) globalShortcut.register(keys, action);   // false when another app has it; the page's own still works
  }
}

function setOverlay(on) {
  if (!win) return overlayState();
  if (on && !overlay) {
    overlay = win.getBounds();
    look = { ...look, clickThrough: false };
    if (mac) win.setWindowButtonVisibility(false);   // the overlay's own bar has its controls
    win.setBounds(placeOverlay(settings().overlayBounds, screen.getDisplayMatching(settings().overlayBounds ?? overlay).workArea), mac);
    fadeTo(look.opacity);
  } else if (!on && overlay) {
    saveSettings({ overlayBounds: win.getBounds() });
    win.setBounds(overlay, mac);
    overlay = null;
    hovering = false;
    if (mac) win.setWindowButtonVisibility(true);
    fadeTo(1);
  }
  win.setAlwaysOnTop(overlay !== null && look.pinned, 'floating');
  passClicks();
  shortcuts(overlay !== null);
  saveSettings({ overlayOn: overlay !== null });
  announce();
  return overlayState();
}

function updateLook(change) {
  if (!win) return overlayState();
  look = changeLook(look, change);
  saveSettings({ overlayLook: { opacity: look.opacity, pinned: look.pinned } });
  if (overlay) {
    clearInterval(fading);
    win.setOpacity(look.opacity);
    win.setAlwaysOnTop(look.pinned, 'floating');
  }
  passClicks();
  announce();
  return overlayState();
}

// Only this window's own pages talk to the app: its start page, and Roomside's.
function ours(event) {
  const url = event.senderFrame?.url ?? '';
  return event.sender === win?.webContents && (url.startsWith('file:') || url.startsWith(`${ROOMSIDE}/`));
}
ipcMain.handle('overlay:get', event => ours(event) ? overlayState() : null);
ipcMain.handle('overlay:set', (event, on) => ours(event) ? setOverlay(Boolean(on)) : null);
ipcMain.handle('overlay:update', (event, change) => ours(event) ? updateLook(change) : null);
ipcMain.on('overlay:hover', (event, inside) => { if (ours(event)) { hovering = Boolean(inside); passClicks(); } });
ipcMain.on('window:control', (event, action) => {   // the buttons Roomside draws where Windows would put its own
  if (!ours(event) || !win) return;
  if (action === 'minimize') win.minimize();
  else if (action === 'maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
  else if (action === 'close') win.close();
});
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
    // No title bar: Roomside's own top bar is the one you drag, with the Mac's window buttons inset in it, and on
    // Windows and Linux, Roomside draws minimize, maximize, and close itself.
    ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 21 } } : { frame: false }),
    webPreferences: { preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  // Interview Lab, Translate, and other links open in your browser, where its speech recognition works too.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  // Only Roomside and the start page: a file dropped outside Context's drop zone mustn't open in the window instead.
  const startPage = pathToFileURL(join(here, 'start.html')).href;
  win.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith(`${ROOMSIDE}/`) || url === startPage) return;
    event.preventDefault();
    if (/^https?:/.test(url)) void shell.openExternal(url);
  });
  win.webContents.on('did-start-loading', () => { hovering = false; passClicks(); });   // a reload starts with the pointer off the bar
  win.on('closed', () => { win = null; overlay = null; shortcuts(false); });
  void win.loadFile(join(here, 'start.html')).then(connect);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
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
  app.on('will-quit', () => globalShortcut.unregisterAll());
}
