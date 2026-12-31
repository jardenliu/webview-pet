/**
 * Animation media format resolution, URL mapping, macOS HEVC-alpha MOV preference,
 * WKWebView Blob fast-path detection, and HTTP Range parsing.
 */
import type { AnimationFormat, PetAnimations } from '../types.js';

export type VideoExt = '.mov' | '.mp4' | '.webm';
export const VIDEO_EXTENSIONS: readonly VideoExt[] = ['.mov', '.mp4', '.webm'];

const VIDEO_EXT_RE = /\.(mov|mp4|webm)(?:[?#].*)?$/i;

export interface ResolvedAnimationFile {
  file: string;
  ext: VideoExt;
  source: 'explicit' | 'preferred' | 'fallback';
}

export function hasVideoExtension(name: string): boolean {
  return VIDEO_EXT_RE.test(name.trim());
}

export function getVideoExtension(nameOrUrl: string): VideoExt | null {
  const m = VIDEO_EXT_RE.exec(nameOrUrl.trim());
  return m ? (`.${m[1]!.toLowerCase()}` as VideoExt) : null;
}

export function stripVideoExtension(name: string): string {
  return name.replace(/\.(mov|mp4|webm)$/i, '');
}

export function isMacPlatform(platform: string): boolean {
  return platform === 'darwin';
}

export function preferredVideoExtensions(platform: string, format: AnimationFormat = 'auto'): readonly VideoExt[] {
  if (format === 'mov') return ['.mov', '.mp4', '.webm'];
  if (format === 'webm') return ['.webm', '.mov', '.mp4'];
  return isMacPlatform(platform) ? ['.mov', '.mp4', '.webm'] : ['.webm', '.mov', '.mp4'];
}

export function defaultVideoExtension(platform: string, format: AnimationFormat = 'auto'): VideoExt {
  return preferredVideoExtensions(platform, format)[0]!;
}

export function preferredVideoFormat(platform: string, format: AnimationFormat = 'auto'): 'mov' | 'webm' {
  return defaultVideoExtension(platform, format) === '.webm' ? 'webm' : 'mov';
}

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

export function resolveAnimationFile(
  animName: string,
  availableFiles: ReadonlySet<string>,
  platform: string,
  format: AnimationFormat = 'auto',
): ResolvedAnimationFile | null {
  const trimmed = animName.trim();
  if (!trimmed) return null;

  const explicitExt = getVideoExtension(trimmed);
  if (explicitExt !== null) {
    return availableFiles.has(trimmed) ? { file: trimmed, ext: explicitExt, source: 'explicit' } : null;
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
  assetMap: Record<string, string>;
  fallbacks: Array<{ anim: string; resolved: ResolvedAnimationFile }>;
}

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
    if (resolved.source === 'fallback') fallbacks.push({ anim, resolved });
  }
  return { assetMap, fallbacks };
}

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
 * macOS WKWebView's AppleCoreMedia stalls on `.mov`/`.mp4` over custom `pet://`
 * protocol; fetching once and handing a `blob:` URL to `<video>` preserves alpha
 * and loads reliably and rapidly.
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
  if (isMacWebKit && ext === null && absUrl.startsWith('pet://localhost/anim/')) return true;
  return false;
}

export type ByteRangeResult = { start: number; end: number } | null | 'invalid';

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
    const suffix = Number(endStr);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    const start = Math.max(0, totalSize - Math.floor(suffix));
    return { start, end: totalSize - 1 };
  }

  const start = Number(startStr);
  if (!Number.isFinite(start) || start < 0 || !Number.isInteger(start) || start >= totalSize) {
    return 'invalid';
  }

  if (!endStr) return { start, end: totalSize - 1 };

  const end = Number(endStr);
  if (!Number.isFinite(end) || end < start || !Number.isInteger(end)) return 'invalid';
  return { start, end: Math.min(end, totalSize - 1) };
}
