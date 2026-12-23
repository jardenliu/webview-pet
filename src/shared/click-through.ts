/**
 * Pure click-through policy helpers shared by the host and renderer.
 */
import type { ClickThroughMode } from './types.js';

export type { ClickThroughMode };

/** Normalize any user input into a valid `ClickThroughMode` (defaults to `'auto'`). */
export function normalizeClickThroughMode(value: unknown): ClickThroughMode {
  if (value === true) return true;
  if (value === false) return false;
  return 'auto';
}

/** Whether cursor-position polling (`cursorInHit`) should run for this mode. */
export function shouldPollForClickThrough(mode: ClickThroughMode): boolean {
  return mode === 'auto';
}

/** Initial native `setIgnoreCursorEvents(...)` state (`true` = clicks pass through). */
export function initialIgnoreCursorEvents(mode: ClickThroughMode): boolean {
  return mode !== false;
}

/**
 * Fixed `setIgnoreCursorEvents(...)` value for explicit boolean modes, or `null`
 * when `'auto'` mode should decide dynamically based on cursor hit-testing.
 */
export function fixedIgnoreCursorEvents(mode: ClickThroughMode): boolean | null {
  if (mode === true) return true;
  if (mode === false) return false;
  return null;
}
