import { describe, expect, it } from 'vitest';
import { changeLook, placeOverlay } from './overlay.mjs';

describe('changeLook', () => {
  const look = { opacity: 0.9, pinned: true, clickThrough: false };

  it('takes the opacity, pin, and click-through the page asks for', () => {
    expect(changeLook(look, { opacity: 0.55 })).toEqual({ ...look, opacity: 0.55 });
    expect(changeLook(look, { pinned: false, clickThrough: true })).toEqual({ opacity: 0.9, pinned: false, clickThrough: true });
  });

  it('keeps the overlay visible, and ignores values that make no sense', () => {
    expect(changeLook(look, { opacity: 0 }).opacity).toBe(0.3);
    expect(changeLook(look, { opacity: 4 }).opacity).toBe(1);
    expect(changeLook(look, { opacity: Number.NaN, pinned: 'yes', clickThrough: 1 })).toEqual(look);
    expect(changeLook(look, null)).toEqual(look);
  });
});

describe('placeOverlay', () => {
  const area = { x: 0, y: 25, width: 1470, height: 833 };

  it('goes to the top right of the screen the first time', () => {
    expect(placeOverlay(undefined, area)).toEqual({ x: 1030, y: 45, width: 420, height: 720 });
  });

  it('goes back where you left it, unless that no longer fits on the screen', () => {
    const left = { x: 100, y: 100, width: 380, height: 500 };
    expect(placeOverlay(left, area)).toEqual(left);
    expect(placeOverlay({ ...left, x: 2000 }, area)).toEqual({ x: 1030, y: 45, width: 420, height: 720 });   // a monitor that's gone
  });
});
