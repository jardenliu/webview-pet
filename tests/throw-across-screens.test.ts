import { describe, expect, test } from 'bun:test';
import { Pet } from '../src/host/pet.js';
import type { HostCommand } from '../src/shared/types.js';
import type { PetWindow } from '../src/host/pet-window.js';

const dualMonitors = [
  { name: 'Primary', scaleFactor: 1, position: { x: 0, y: 0 }, size: { width: 1920, height: 1080 } },
  { name: 'Secondary', scaleFactor: 1, position: { x: 1920, y: 0 }, size: { width: 1920, height: 1080 } },
];

function attachMockWindow(pet: Pet): HostCommand[] {
  const sent: HostCommand[] = [];
  pet.window = {
    send(cmd: HostCommand) {
      sent.push(cmd);
    },
    updateGeometry() {},
    dispose() {},
  } as unknown as PetWindow;
  pet.flushPendingCommands();
  return sent;
}

describe('throwAcrossScreens configuration and runtime API', () => {
  test('defaults to true (enabled) when omitted everywhere', () => {
    const pet = new Pet(
      { id: 'p1', assetsDir: '/nonexistent', animations: { idle: ['idle'] } },
      { monitors: dualMonitors, platform: 'linux' },
    );
    expect(pet.getThrowAcrossScreens()).toBe(true);
    expect(pet.renderer.throwAcrossScreens).toBe(true);
  });

  test('inherits app-level throwAcrossScreens and allows per-pet override', () => {
    const petDefaultFalse = new Pet(
      { id: 'p2', assetsDir: '/nonexistent', animations: { idle: ['idle'] } },
      { monitors: dualMonitors, platform: 'linux', throwAcrossScreens: false },
    );
    expect(petDefaultFalse.getThrowAcrossScreens()).toBe(false);
    expect(petDefaultFalse.renderer.throwAcrossScreens).toBe(false);

    const petOverrideTrue = new Pet(
      { id: 'p3', assetsDir: '/nonexistent', animations: { idle: ['idle'] }, throwAcrossScreens: true },
      { monitors: dualMonitors, platform: 'linux', throwAcrossScreens: false },
    );
    expect(petOverrideTrue.getThrowAcrossScreens()).toBe(true);
    expect(petOverrideTrue.renderer.throwAcrossScreens).toBe(true);

    const petOverrideFalse = new Pet(
      { id: 'p4', assetsDir: '/nonexistent', animations: { idle: ['idle'] }, throwAcrossScreens: false },
      { monitors: dualMonitors, platform: 'linux', throwAcrossScreens: true },
    );
    expect(petOverrideFalse.getThrowAcrossScreens()).toBe(false);
    expect(petOverrideFalse.renderer.throwAcrossScreens).toBe(false);
  });

  test('falls back to !physics.confineToScreen when throwAcrossScreens is omitted, and explicit flag wins', () => {
    const legacyConfined = new Pet(
      { id: 'p5', assetsDir: '/nonexistent', animations: { idle: ['idle'] } },
      { monitors: dualMonitors, platform: 'linux', physics: { confineToScreen: true } },
    );
    expect(legacyConfined.getThrowAcrossScreens()).toBe(false);
    expect(legacyConfined.renderer.throwAcrossScreens).toBe(false);

    // Explicit throwAcrossScreens: true overrides confineToScreen: true for throws
    const explicitTrue = new Pet(
      { id: 'p6', assetsDir: '/nonexistent', animations: { idle: ['idle'] }, throwAcrossScreens: true },
      { monitors: dualMonitors, platform: 'linux', physics: { confineToScreen: true } },
    );
    expect(explicitTrue.getThrowAcrossScreens()).toBe(true);
    expect(explicitTrue.renderer.throwAcrossScreens).toBe(true);
  });

  test('throwAt forwards optional acrossScreens override in command payload', () => {
    const pet = new Pet(
      { id: 'p7', assetsDir: '/nonexistent', animations: { idle: ['idle'] } },
      { monitors: dualMonitors, platform: 'linux' },
    );
    const sent = attachMockWindow(pet);

    pet.throwAt(45, 1.2);
    pet.throwAt(45, 1.2, { acrossScreens: false });
    pet.throwAt(180, 0.8, { acrossScreens: true });

    expect(sent).toEqual([
      { t: 'throw', angle: 45, power: 1.2, acrossScreens: undefined },
      { t: 'throw', angle: 45, power: 1.2, acrossScreens: false },
      { t: 'throw', angle: 180, power: 0.8, acrossScreens: true },
    ]);
  });

  test('setThrowAcrossScreens updates state, renderer config, and dispatches runtime command', () => {
    const pet = new Pet(
      { id: 'p8', assetsDir: '/nonexistent', animations: { idle: ['idle'] } },
      { monitors: dualMonitors, platform: 'linux' },
    );
    // Toggle before window attach (buffered)
    pet.setThrowAcrossScreens(false);
    expect(pet.getThrowAcrossScreens()).toBe(false);
    expect(pet.renderer.throwAcrossScreens).toBe(false);

    const sent = attachMockWindow(pet);
    expect(sent).toEqual([{ t: 'throw-across-screens', enabled: false }]);

    // Toggle after window attach (immediate)
    pet.setThrowAcrossScreens(true);
    expect(pet.getThrowAcrossScreens()).toBe(true);
    expect(pet.renderer.throwAcrossScreens).toBe(true);
    expect(sent).toEqual([
      { t: 'throw-across-screens', enabled: false },
      { t: 'throw-across-screens', enabled: true },
    ]);
  });
});
