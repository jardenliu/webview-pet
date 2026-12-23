import { describe, expect, test } from 'bun:test';
import {
  fixedIgnoreCursorEvents,
  initialIgnoreCursorEvents,
  normalizeClickThroughMode,
  shouldPollForClickThrough,
} from '../src/shared/click-through.js';
import { Pet } from '../src/host/pet.js';
import type { PetConfig } from '../src/shared/types.js';

describe('click-through helpers', () => {
  test('normalizeClickThroughMode preserves booleans and falls back to auto', () => {
    expect(normalizeClickThroughMode(true)).toBe(true);
    expect(normalizeClickThroughMode(false)).toBe(false);
    expect(normalizeClickThroughMode('auto')).toBe('auto');
    expect(normalizeClickThroughMode(undefined)).toBe('auto');
    expect(normalizeClickThroughMode(null)).toBe('auto');
    expect(normalizeClickThroughMode('invalid')).toBe('auto');
  });

  test('polling, initial ignore-cursor-events, and fixed mode decisions', () => {
    expect(shouldPollForClickThrough('auto')).toBe(true);
    expect(shouldPollForClickThrough(true)).toBe(false);
    expect(shouldPollForClickThrough(false)).toBe(false);

    expect(initialIgnoreCursorEvents('auto')).toBe(true);
    expect(initialIgnoreCursorEvents(true)).toBe(true);
    expect(initialIgnoreCursorEvents(false)).toBe(false);

    expect(fixedIgnoreCursorEvents(true)).toBe(true);
    expect(fixedIgnoreCursorEvents(false)).toBe(false);
    expect(fixedIgnoreCursorEvents('auto')).toBeNull();
  });
});

describe('Pet clickThrough configuration and runtime updates', () => {
  const monitors = [{ scaleFactor: 1, size: { width: 1920, height: 1080 }, position: { x: 0, y: 0 } }];
  const baseConfig: PetConfig = {
    id: 'bean',
    assetsDir: './examples/assets',
    animations: { idle: ['待机呼吸'] },
  };

  test('defaults to auto, inherits app default, and supports per-pet override', () => {
    const pDefault = new Pet(baseConfig, { monitors, platform: 'darwin' });
    expect(pDefault.getClickThrough()).toBe('auto');
    expect(pDefault.renderer.clickThrough).toBe('auto');
    pDefault.dispose();

    const pInherited = new Pet(baseConfig, { monitors, platform: 'darwin', clickThrough: false });
    expect(pInherited.getClickThrough()).toBe(false);
    expect(pInherited.renderer.clickThrough).toBe(false);
    pInherited.dispose();

    const pOverride = new Pet({ ...baseConfig, clickThrough: true }, { monitors, platform: 'darwin', clickThrough: false });
    expect(pOverride.getClickThrough()).toBe(true);
    expect(pOverride.renderer.clickThrough).toBe(true);
    pOverride.dispose();
  });

  test('setClickThrough updates config and buffers sync command before window attach', () => {
    const pet = new Pet(baseConfig, { monitors, platform: 'darwin' });
    pet.setClickThrough(true);
    expect(pet.getClickThrough()).toBe(true);
    expect(pet.renderer.clickThrough).toBe(true);

    pet.setClickThrough(false);
    expect(pet.getClickThrough()).toBe(false);
    expect(pet.renderer.clickThrough).toBe(false);

    pet.setClickThrough('auto');
    expect(pet.getClickThrough()).toBe('auto');
    expect(pet.renderer.clickThrough).toBe('auto');
    pet.dispose();
  });
});
