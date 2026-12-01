// What Roomside's pages may ask of the desktop app (electron/main.mjs). CommonJS, as sandboxed preload scripts must be.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('roomsideApp', {
  // Roomside's page (src/desktop.ts): the overlay keeps a compact window on top of your call.
  getOverlay: () => ipcRenderer.invoke('overlay:get'),
  setOverlay: on => ipcRenderer.invoke('overlay:set', Boolean(on)),
  // The start page (electron/start.html), while Roomside's server starts.
  onStatus: callback => { ipcRenderer.on('status', (_event, status) => callback(status)); },
  chooseFolder: () => ipcRenderer.invoke('folder:choose'),
  retry: () => ipcRenderer.invoke('connect'),
});
