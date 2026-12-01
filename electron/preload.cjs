// What Roomside's pages may ask of the desktop app (electron/main.mjs). CommonJS, as sandboxed preload scripts must be.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('roomsideApp', {
  platform: process.platform,
  // Roomside's page (src/desktop.ts): the overlay, a compact window over your call. Its state is
  // { on, opacity, pinned, clickThrough }, and the app sends it again whenever it changes, shortcuts included.
  getOverlay: () => ipcRenderer.invoke('overlay:get'),
  setOverlay: on => ipcRenderer.invoke('overlay:set', Boolean(on)),
  updateOverlay: change => ipcRenderer.invoke('overlay:update', change),
  onOverlay: listener => {
    const forward = (_event, state) => listener(state);
    ipcRenderer.on('overlay', forward);
    return () => ipcRenderer.removeListener('overlay', forward);
  },
  hoverOverlay: inside => ipcRenderer.send('overlay:hover', Boolean(inside)),   // the top bar stays clickable under the pointer
  windowControl: action => ipcRenderer.send('window:control', action),         // minimize, maximize, or close (Windows, Linux)
  // The start page (electron/start.html), while Roomside's server starts.
  onStatus: callback => { ipcRenderer.on('status', (_event, status) => callback(status)); },
  chooseFolder: () => ipcRenderer.invoke('folder:choose'),
  retry: () => ipcRenderer.invoke('connect'),
});
