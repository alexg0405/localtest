/**
 * Roomside's desktop app (electron/preload.cjs), when this page runs in it. Its overlay is a compact window over your
 * call: see-through as much as you like, pinned on top, and letting clicks pass through to the window underneath.
 */
export type OverlayState = { on: boolean; opacity: number; pinned: boolean; clickThrough: boolean };
export type OverlayLook = Pick<OverlayState, 'opacity' | 'pinned' | 'clickThrough'>;
export type DesktopApp = {
  platform: string;
  getOverlay(): Promise<OverlayState>;
  setOverlay(on: boolean): Promise<OverlayState>;
  updateOverlay(change: Partial<OverlayLook>): Promise<OverlayState>;
  /** The overlay's state whenever it changes, shortcuts included. Returns a function that stops listening. */
  onOverlay(listener: (state: OverlayState) => void): () => void;
  /** Whether the pointer is on the top bar, which stays clickable when clicks pass through the rest. */
  hoverOverlay(inside: boolean): void;
  /** Roomside draws these where Windows and Linux would put their own (the window has no title bar). */
  windowControl(action: 'minimize' | 'maximize' | 'close'): void;
};

const methods = ['getOverlay', 'setOverlay', 'updateOverlay', 'onOverlay', 'hoverOverlay', 'windowControl'] as const;

export function desktopApp(): DesktopApp | null {
  const bridge = (globalThis as { roomsideApp?: Partial<DesktopApp> }).roomsideApp;
  return bridge && methods.every(name => typeof bridge[name] === 'function') ? bridge as DesktopApp : null;
}
