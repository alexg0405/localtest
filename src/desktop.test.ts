import { afterEach, describe, expect, it } from 'vitest';
import { desktopApp, type OverlayState } from './desktop';

afterEach(() => { delete (globalThis as { roomsideApp?: unknown }).roomsideApp; });

describe('desktopApp', () => {
  it('is there only in the desktop app, which exposes the overlay', async () => {
    expect(desktopApp()).toBeNull();
    (globalThis as { roomsideApp?: unknown }).roomsideApp = { getOverlay: async () => null, setOverlay: async () => null };
    expect(desktopApp()).toBeNull();   // an older app's bridge, without the overlay's controls, isn't used
    let state: OverlayState = { on: false, opacity: 0.9, pinned: true, clickThrough: false };
    (globalThis as { roomsideApp?: unknown }).roomsideApp = {
      platform: 'darwin', getOverlay: async () => state, setOverlay: async (on: boolean) => (state = { ...state, on }),
      updateOverlay: async (change: Partial<OverlayState>) => (state = { ...state, ...change }), onOverlay: () => () => undefined,
      hoverOverlay: () => undefined, windowControl: () => undefined,
    };
    const app = desktopApp()!;
    expect(await app.setOverlay(true)).toEqual({ on: true, opacity: 0.9, pinned: true, clickThrough: false });
    expect(await app.updateOverlay({ opacity: 0.6, clickThrough: true })).toEqual({ on: true, opacity: 0.6, pinned: true, clickThrough: true });
  });
});
