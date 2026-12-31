/**
 * Custom protocol asset server (`pet://localhost/…`).
 *
 * Serves declarative renderer files, animation videos (with HTTP Range 206/416
 * support and strict path-traversal checks), custom fonts, built-in click audio,
 * and local bubble images / local animations.
 */
import { open, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hasVideoExtension,
  parseByteRange,
  preferredVideoExtensions,
} from '../core/media.js';
import type { AnimationFormat } from '../types.js';

const HERE = dirnameOfThisFile();

function dirnameOfThisFile(): string {
  try {
    return fileURLToPath(new URL('.', import.meta.url));
  } catch {
    return process.cwd();
  }
}

export function resolveRendererAssetsDir(): string {
  const prodDir = resolve(HERE, '..', 'renderer');
  if (existsSync(join(prodDir, 'stage.html'))) return prodDir;
  return resolve(HERE, '..', '..', 'src', 'renderer');
}

export function resolveBuiltInClickSoundPath(): string | null {
  const candidates = [
    join(resolveRendererAssetsDir(), 'sound', 'click.wav'),
    join(resolveRendererAssetsDir(), 'assets', 'click.wav'),
    resolve(HERE, '..', '..', 'src', 'renderer', 'assets', 'click.wav'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

export function mimeTypeForFile(filePath: string): string {
  return MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

function isInsideDir(base: string, target: string): boolean {
  const b = resolve(base);
  const t = resolve(target);
  return t === b || t.startsWith(b + sep);
}

function safeJsonStringify(value: unknown): string {
  return JSON.stringify(value).replace(/[\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16));
}

export interface AssetPetInfo {
  assetsDir: string;
  fontFile: string | null;
  platform: string;
  animationFormat: AnimationFormat;
}

export interface AssetServerContext {
  resolvePet: (petId?: string) => AssetPetInfo | null;
  defaultPlatform: string;
}

function parseSubpath(raw: string): { petId: string | null; rest: string } {
  const slash = raw.indexOf('/');
  if (slash === -1) return { petId: null, rest: raw };
  // Check whether the first segment is a known petId; if not, treat the whole string as the asset name.
  return { petId: raw.slice(0, slash), rest: raw.slice(slash + 1) };
}

export function createAssetProtocolHandler(ctx: AssetServerContext): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    const isHead = request.method.toUpperCase() === 'HEAD';
    let pathname = '/index.html';
    try {
      const url = new URL(request.url);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response('Bad URL', { status: 400 });
    }
    if (pathname === '/' || pathname === '') pathname = '/index.html';

    const notFound = () =>
      new Response(isHead ? null : `Not found: ${pathname}`, {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });

    try {
      const rendererDir = resolveRendererAssetsDir();

      if (pathname === '/index.html' || pathname === '/stage.html') {
        const htmlPath = join(rendererDir, 'stage.html');
        if (!isInsideDir(rendererDir, htmlPath)) return notFound();
        const buf = Buffer.from(await readFile(htmlPath, 'utf8'), 'utf8');
        return new Response(isHead ? null : new Uint8Array(buf), {
          status: 200,
          headers: {
            'Content-Type': MIME['.html']!,
            'Content-Length': String(buf.length),
            'Cache-Control': 'no-store',
          },
        });
      }

      if (pathname === '/stage.css' || pathname === '/renderer.js') {
        const assetPath = join(rendererDir, pathname.slice(1));
        if (!isInsideDir(rendererDir, assetPath)) return notFound();
        return await serveFileWithRange(assetPath, request);
      }

      if (pathname === '/sound/click.wav') {
        const soundPath = resolveBuiltInClickSoundPath();
        if (!soundPath) return notFound();
        return await serveFileWithRange(soundPath, request);
      }

      if (pathname.startsWith('/anim/')) {
        const raw = pathname.slice('/anim/'.length);
        if (!raw || raw.includes('..') || raw.includes('\\')) return notFound();

        let petInfo: AssetPetInfo | null = null;
        let animName = raw;

        const split = parseSubpath(raw);
        if (split.petId) {
          const byPetId = ctx.resolvePet(split.petId);
          if (byPetId && split.rest && !split.rest.includes('..') && !split.rest.includes('/')) {
            petInfo = byPetId;
            animName = split.rest;
          }
        }
        if (!petInfo) {
          petInfo = ctx.resolvePet();
        }
        if (!petInfo || !animName || animName.includes('..') || animName.includes('/')) {
          return notFound();
        }

        const assetsDir = resolve(petInfo.assetsDir);
        const exactPath = join(assetsDir, animName);
        if (!isInsideDir(assetsDir, exactPath)) return notFound();
        if (existsSync(exactPath)) {
          return await serveFileWithRange(exactPath, request);
        }

        if (!hasVideoExtension(animName)) {
          const exts = preferredVideoExtensions(petInfo.platform || ctx.defaultPlatform, petInfo.animationFormat);
          for (const ext of exts) {
            const candidate = join(assetsDir, animName + ext);
            if (!isInsideDir(assetsDir, candidate)) continue;
            if (existsSync(candidate)) {
              return await serveFileWithRange(candidate, request);
            }
          }
        }
        return notFound();
      }

      if (pathname.startsWith('/font/')) {
        const rawId = pathname.slice('/font/'.length);
        const petInfo = ctx.resolvePet(rawId || undefined);
        if (!petInfo?.fontFile) return notFound();
        return await serveFileWithRange(petInfo.fontFile, request);
      }

      if (pathname.startsWith('/local/')) {
        const target = pathname.slice('/local/'.length);
        if (!target || !isAbsolute(target)) return notFound();
        return await serveFileWithRange(target, request);
      }

      // Static fallback inside renderer assets directory
      const rel = normalize(pathname).replace(/^([/\\])+/, '');
      const file = join(rendererDir, rel);
      if (!isInsideDir(rendererDir, file)) return notFound();
      return await serveFileWithRange(file, request);
    } catch {
      return notFound();
    }
  };
}

/**
 * Serve a local file with `Accept-Ranges: bytes`, `Content-Length`, and HTTP
 * `Range` (`206 Partial Content` / `416 Range Not Satisfiable`) support using
 * bounded file reads so large animation videos are not fully buffered on range probes.
 */
export async function serveFileWithRange(filePath: string, request?: Request): Promise<Response> {
  const fh = await open(filePath, 'r');
  try {
    const stat = await fh.stat();
    if (!stat.isFile()) {
      return new Response(null, { status: 404 });
    }
    const total = stat.size;
    const contentType = mimeTypeForFile(filePath);
    const isHead = request?.method.toUpperCase() === 'HEAD';
    const rangeHeader = request?.headers.get('range');

    if (rangeHeader) {
      const parsed = parseByteRange(rangeHeader, total);
      if (parsed === 'invalid') {
        return new Response(null, {
          status: 416,
          headers: {
            'Content-Type': contentType,
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes */${total}`,
          },
        });
      }
      if (parsed !== null) {
        const len = parsed.end - parsed.start + 1;
        const buf = Buffer.allocUnsafe(len);
        if (!isHead && len > 0) {
          await fh.read(buf, 0, len, parsed.start);
        }
        return new Response(isHead ? null : new Uint8Array(buf), {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${parsed.start}-${parsed.end}/${total}`,
            'Content-Length': String(len),
          },
        });
      }
    }

    const buf = isHead ? Buffer.alloc(0) : await fh.readFile();
    return new Response(isHead ? null : new Uint8Array(buf), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(total),
      },
    });
  } finally {
    await fh.close();
  }
}

export { safeJsonStringify };
