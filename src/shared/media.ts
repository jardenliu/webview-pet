/**
 * Animation media format selection and URL helpers shared by host and renderer.
 *
 * Why macOS prefers `.mov`:
 * macOS WKWebView (Apple WebKit) decodes VP9 WebM via its media pipeline, but
 * drops the WebM VP9 alpha channel (rendering opaque black). QuickTime `.mov`
 * with HEVC-alpha (`hvc1`) — or `.mp4` HEVC-alpha — preserves transparency
 * natively in AVFoundation / WKWebView. Windows WebView2 and Linux WebKitGTK
 * natively decode VP9-alpha `.webm` with transparency.
 */
import type { AnimationFormat, PetAnimations } from './types.js';

export type { AnimationFormat };

/** Supported transparent animation video extensions. */
export type VideoExt = '.mov' | '.mp4' | '.webm';

export const VIDEO_EXTENSIONS: readonly VideoExt[] = ['.mov', '.mp4', '.webm'];

const VIDEO_EXT_RE = /\.(mov|mp4|webm)(?:[?#].*)?$/i;

/** Resolved animation file inside `assetsDir`. */
export interface ResolvedAnimationFile {
  /** Actual filename inside `assetsDir`, e.g. `'待机呼吸.mov'`. */
  file: string;
  /** Matched video extension. */
  ext: VideoExt;
  /**
   * How the file was chosen:
   * - `'explicit'`  — animation name already specified an extension (e.g. `'待机呼吸.mov'`)
   * - `'preferred'` — matched the first extension in the platform's priority order
   * - `'fallback'`  — matched a secondary format because the preferred one was absent
   */
  source: 'explicit' | 'preferred' | 'fallback';
}

/** Whether an animation name or URL already ends with a supported video extension. */
export function hasVideoExtension(name: string): boolean {
  return VIDEO_EXT_RE.test(name.trim());
}

/** Extract the lowercase video extension (`.mov` / `.mp4` / `.webm`), or null. */
export function getVideoExtension(nameOrUrl: string): VideoExt | null {
  const m = VIDEO_EXT_RE.exec(nameOrUrl.trim());
  return m ? (`.${m[1]!.toLowerCase()}` as VideoExt) : null;
}

/** Strip a trailing supported video extension from an animation name or path. */
export function stripVideoExtension(name: string): string {
  return name.replace(/\.(mov|mp4|webm)$/i, '');
}

/** Whether the given Node/Bun `process.platform` identifier is macOS. */
export function isMacPlatform(platform: string): boolean {
  return platform === 'darwin';
}

/**
 * Ordered list of video extensions to probe for a given platform and format
 * preference.
 *
 * - `'mov'` → `.mov` → `.mp4` → `.webm`
 * - `'webm'` → `.webm` → `.mov` → `.mp4`
 * - `'auto'` on macOS (`darwin`) → `.mov` → `.mp4` → `.webm`
 * - `'auto'` elsewhere → `.webm` → `.mov` → `.mp4`
 */
export function preferredVideoExtensions(platform: string, format: AnimationFormat = 'auto'): readonly VideoExt[] {
  if (format === 'mov') return ['.mov', '.mp4', '.webm'];
  if (format === 'webm') return ['.webm', '.mov', '.mp4'];
  return isMacPlatform(platform) ? ['.mov', '.mp4', '.webm'] : ['.webm', '.mov', '.mp4'];
}

/** Primary video extension for a given platform and format preference. */
export function defaultVideoExtension(platform: string, format: AnimationFormat = 'auto'): VideoExt {
  return preferredVideoExtensions(platform, format)[0]!;
}

/** Preferred video family for renderer config. */
export function preferredVideoFormat(platform: string, format: AnimationFormat = 'auto'): 'mov' | 'webm' {
  const ext = defaultVideoExtension(platform, format);
  return ext === '.webm' ? 'webm' : 'mov';
}

/** MIME type for a video extension. */
export function mimeTypeForVideoExt(ext: VideoExt): string {
  switch (ext) {
    case '.mov':
      return 'video/quicktime';
    case '.mp4':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
  }
}

/**
 * Resolve one animation pool name against the files present in `assetsDir`.
 *
 * Returns `null` when no matching file exists in `availableFiles` (or when
 * `animName` is blank).
 */
export function resolveAnimationFile(
  animName: string,
  availableFiles: ReadonlySet<string>,
  platform: string,
  format: AnimationFormat = 'auto',
): ResolvedAnimationFile | null {
  const trimmed = animName.trim();
  if (!trimmed) return null;

  // Explicit extension (e.g. `'待机呼吸.mov'`): honour it directly.
  const explicitExt = getVideoExtension(trimmed);
  if (explicitExt !== null) {
    if (availableFiles.has(trimmed)) {
      return { file: trimmed, ext: explicitExt, source: 'explicit' };
    }
    return null;
  }

  const base = stripVideoExtension(trimmed);
  const exts = preferredVideoExtensions(platform, format);
  for (let i = 0; i < exts.length; i++) {
    const ext = exts[i]!;
    const candidate = base + ext;
    if (availableFiles.has(candidate)) {
      return { file: candidate, ext, source: i === 0 ? 'preferred' : 'fallback' };
    }
  }
  return null;
}

/** Collect all unique animation names referenced by a `PetAnimations` config. */
export function collectAnimationNames(animations: PetAnimations | undefined): string[] {
  if (!animations) return [];
  const out = new Set<string>();
  const add = (name: string | undefined) => {
    if (typeof name === 'string' && name.length > 0) out.add(name);
  };
  const addSlot = (slot: string | string[] | undefined) => {
    if (!slot) return;
    if (typeof slot === 'string') add(slot);
    else for (const n of slot) add(n);
  };

  for (const n of animations.idle ?? []) add(n);
  for (const n of animations.turn ?? []) add(n);
  for (const n of animations.drag ?? []) add(n);
  for (const n of animations.clicks ?? []) add(n);
  if (animations.moves) {
    for (const a of animations.moves.actions ?? []) add(a.name);
  }
  for (const cat of animations.categories ?? []) {
    for (const n of cat.actions ?? []) add(n);
  }
  if (animations.events) {
    for (const slot of animations.events.whisper ?? []) addSlot(slot);
    for (const slot of animations.events.status ?? []) addSlot(slot);
  }
  for (const set of animations.sleep ?? []) {
    for (const n of set.start ?? []) add(n);
    for (const n of set.loop ?? []) add(n);
    for (const n of set.end ?? []) add(n);
  }
  return [...out];
}

export interface AnimationAssetMapResult {
  /** Map of animation pool name → actual filename in `assetsDir`. */
  assetMap: Record<string, string>;
  /** Animation names that fell back to a secondary format (e.g. `.webm` on macOS). */
  fallbacks: Array<{ anim: string; resolved: ResolvedAnimationFile }>;
}

/**
 * Resolve all configured animation names against `availableFiles` in `assetsDir`.
 */
export function buildAnimationAssetMap(
  animNames: readonly string[],
  availableFiles: ReadonlySet<string>,
  platform: string,
  format: AnimationFormat = 'auto',
): AnimationAssetMapResult {
  const assetMap: Record<string, string> = {};
  const fallbacks: Array<{ anim: string; resolved: ResolvedAnimationFile }> = [];
  for (const anim of animNames) {
    const resolved = resolveAnimationFile(anim, availableFiles, platform, format);
    if (!resolved) continue;
    assetMap[anim] = resolved.file;
    if (resolved.source === 'fallback') {
      fallbacks.push({ anim, resolved });
    }
  }
  return { assetMap, fallbacks };
}

/**
 * Build the renderer asset URL for an animation name.
 *
 * - If `assetMap` already resolved `animName` (e.g. `'待机呼吸' → '待机呼吸.mov'`),
 *   emits `assetBase + encodeURIComponent(resolvedFile)` directly.
 * - If `animName` already carries a video extension (e.g. `'待机呼吸.mov'`),
 *   emits `assetBase + encodeURIComponent(animName)`.
 * - Otherwise, for the built-in `'anim/'` protocol route, emits
 *   `assetBase + encodeURIComponent(animName)` so the asset server can resolve
 *   it dynamically on disk using the platform's extension priority.
 * - For any other custom `assetBase` (e.g. an external CDN prefix), appends
 *   `defaultExt ?? '.webm'`.
 */
export function buildAnimationUrl(
  assetBase: string,
  animName: string,
  assetMap?: Readonly<Record<string, string>>,
  defaultExt?: VideoExt,
): string {
  const mapped = assetMap?.[animName];
  if (mapped) return assetBase + encodeURIComponent(mapped);
  if (hasVideoExtension(animName)) return assetBase + encodeURIComponent(animName);
  if (assetBase === 'anim/') return assetBase + encodeURIComponent(animName);
  return assetBase + encodeURIComponent(animName) + (defaultExt ?? '.webm');
}

/**
 * Whether a video source URL should be loaded via `fetch()` → `URL.createObjectURL(blob)`.
 *
 * macOS WKWebView's `AppleCoreMedia` issues dozens to hundreds of tiny byte-range
 * probes when loading `.mov` / `.mp4` directly over a custom `WKURLSchemeHandler`
 * (`pet://`), causing multi-second stalls or load timeouts. Fetching the bytes
 * once over `pet://` and handing WKWebView a `blob:` URL loads in ~60–170ms with
 * full HEVC-alpha transparency. External `http(s)://`, `blob:`, and `data:` URLs
 * are returned `false` so they play directly without CORS issues.
 */
export function shouldLoadVideoViaBlob(targetUrl: string, pageHref: string, isMacWebKit: boolean): boolean {
  let absUrl = targetUrl;
  try {
    absUrl = new URL(targetUrl, pageHref).href;
  } catch {
    return false;
  }
  if (!absUrl.startsWith('pet://')) return false;
  const ext = getVideoExtension(absUrl);
  if (ext === '.mov' || ext === '.mp4') return true;
  // Extensionless dynamic `/anim/<name>` on macOS WebKit may resolve server-side
  // to `.mov` / `.mp4`; fetch once so `Content-Type` drives the Blob MIME type.
  if (isMacWebKit && ext === null && absUrl.startsWith('pet://localhost/anim/')) return true;
  return false;
}

export type ByteRangeResult = { start: number; end: number } | null | 'invalid';

/**
 * Parse an HTTP `Range: bytes=…` header against `totalSize`.
 *
 * - Returns `null` if the header is absent or not a single `bytes=…` range.
 * - Returns `'invalid'` if the range is syntactically a byte range but unsatisfiable (HTTP 416).
 * - Returns `{ start, end }` (inclusive byte indices) when satisfiable.
 */
export function parseByteRange(rangeHeader: string | null | undefined, totalSize: number): ByteRangeResult {
  if (!rangeHeader) return null;
  const trimmed = rangeHeader.trim();
  const m = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!m) return null;
  const startStr = m[1]!;
  const endStr = m[2]!;
  if (!startStr && !endStr) return 'invalid';
  if (totalSize <= 0) return 'invalid';

  if (!startStr) {
    // Suffix range: `bytes=-N`
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    const start = Math.max(0, totalSize - Math.floor(suffix));
    return { start, end: totalSize - 1 };
  }

  const start = Number(startStr);
  if (!Number.isFinite(start) || start < 0 || !Number.isInteger(start)) return 'invalid';
  if (start >= totalSize) return 'invalid';

  if (!endStr) {
    return { start, end: totalSize - 1 };
  }

  const end = Number(endStr);
  if (!Number.isFinite(end) || end < start || !Number.isInteger(end)) return 'invalid';
  return { start, end: Math.min(end, totalSize - 1) };
}
