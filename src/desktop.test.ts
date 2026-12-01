import { afterEach, describe, expect, it } from 'vitest';
import { desktopApp } from './desktop';

afterEach(() => { delete (globalThis as { roomsideApp?: unknown }).roomsideApp; });

describe('desktopApp', () => {
  it('is there only in the desktop app, which exposes the overlay', async () => {
    expect(desktopApp()).toBeNull();
    (globalThis as { roomsideApp?: unknown }).roomsideApp = { getOverlay: async () => false };
    expect(desktopApp()).toBeNull();   // an incomplete bridge isn't used
    let on = false;
    (globalThis as { roomsideApp?: unknown }).roomsideApp = { getOverlay: async () => on, setOverlay: async (value: boolean) => (on = value) };
    expect(await desktopApp()!.setOverlay(true)).toBe(true);
    expect(await desktopApp()!.getOverlay()).toBe(true);
  });
});
