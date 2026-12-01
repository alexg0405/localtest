/** Roomside's desktop app (electron/preload.cjs), when this page runs in it: it can keep a compact window on top of a call. */
export type DesktopApp = { getOverlay(): Promise<boolean>; setOverlay(on: boolean): Promise<boolean> };

export function desktopApp(): DesktopApp | null {
  const bridge = (globalThis as { roomsideApp?: Partial<DesktopApp> }).roomsideApp;
  return bridge && typeof bridge.getOverlay === 'function' && typeof bridge.setOverlay === 'function' ? bridge as DesktopApp : null;
}
