/**
 * Custom-protocol asset server: renderer files, animation webm/mov assets,
 * fonts, sounds and local bubble images, all served over `pet://localhost/…`.
 */
import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hasVideoExtension,
  parseByteRange,
  preferredVideoExtensions,
  type AnimationFormat,
} from '../shared/media.js';
import type { RendererConfig } from '../shared/types.js';

const HERE = dirnameOfThisFile();

function dirnameOfThisFile(): string {
  // Works for both ESM (import.meta.url) and bundled output under dist/host.
  try {
    return fileURLToPath(new URL('.', import.meta.url));
  } catch {
    return process.cwd();
  }
}

/** Directory holding the built renderer assets (index.html, renderer.js, …). */
export const rendererAssetsDir = (): string => resolve(HERE, '..', 'renderer');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css',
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
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
};

const mimeOf = (path: string): string => MIME[extname(path).toLowerCase()] ?? 'application/octet-stream';

/** Reject any path that escapes its base directory. */
const inside = (base: string, target: string): boolean => {
  const b = resolve(base);
  const t = resolve(target);
  return t === b || t.startsWith(b + sep);
};

export interface AssetContext {
  /** Absolute path of the pet's animation directory. */
  assetsDir: string;
  /** Absolute path of the custom font file, or null. */
  fontFile: string | null;
  /** Renderer boot config served as `/config.json` and injected into index.html. */
  config: () => RendererConfig;
  /** Host platform identifier (defaults to `process.platform`). */
  platform?: string;
  /** Animation format preference (defaults to `'auto'`). */
  animationFormat?: AnimationFormat;
}

/**
 * Create the protocol handler for one pet window. Routes:
 * - `/` `/index.html`        boot page with the config injected
 * - `/renderer.js|styles.css|click.wav`   built renderer assets
 * - `/config.json`           the renderer boot config
 * - `/anim/<name>[.ext]`     animation assets from the pet's assetsDir (auto-resolves `.mov` on macOS)
 * - `/font/<file>`           the configured font file
 * - `/local/<abspath>`       an arbitrary local file (bubble images, local animations/sounds)
 */
export const createAssetHandler = (ctx: AssetContext) => {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/' || pathname === '') pathname = '/index.html';
    const isHead = request.method.toUpperCase() === 'HEAD';

    const notFound = () =>
      new Response(isHead ? null : 'Not found: ' + pathname, {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });

    try {
      if (pathname === '/config.json') {
        const text = JSON.stringify(ctx.config());
        const buf = Buffer.from(text, 'utf8');
        return new Response(isHead ? null : new Uint8Array(buf), {
          headers: {
            'Content-Type': MIME['.json']!,
            'Content-Length': String(buf.length),
          },
        });
      }

      if (pathname === '/index.html') {
        const file = join(rendererAssetsDir(), 'index.html');
        if (!inside(rendererAssetsDir(), file)) return notFound();
        const html = await readFile(file, 'utf8');
        // Escape U+2028/U+2029 so the JSON is safe to inline inside <script>.
        const json = JSON.stringify(ctx.config()).replace(
          new RegExp('[\\u2028\\u2029]', 'g'),
          (c) => '\\u' + c.charCodeAt(0).toString(16),
        );
        const injected = html.replace(
          /\/\*__CONFIG__\*\/null\/\*__CONFIG_END__\*\//,
          () => json,
        );
        const buf = Buffer.from(injected, 'utf8');
        return new Response(isHead ? null : new Uint8Array(buf), {
          headers: {
            'Content-Type': MIME['.html']!,
            'Content-Length': String(buf.length),
          },
        });
      }

      if (pathname.startsWith('/anim/')) {
        const name = pathname.slice('/anim/'.length);
        if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) return notFound();
        const platform = ctx.platform ?? process.platform;
        const format = ctx.animationFormat ?? 'auto';
        const file = join(ctx.assetsDir, name);
        if (!inside(ctx.assetsDir, file)) return notFound();
        try {
          return await fileResponse(file, request);
        } catch {
          // Extensionless animation name (e.g. `/anim/待机呼吸`): resolve on
          // disk in platform priority order (`.mov` → `.mp4` → `.webm` on macOS).
          if (!hasVideoExtension(name)) {
            for (const ext of preferredVideoExtensions(platform, format)) {
              const candidate = join(ctx.assetsDir, name + ext);
              if (!inside(ctx.assetsDir, candidate)) continue;
              try {
                return await fileResponse(candidate, request);
              } catch {
                continue;
              }
            }
          }
          return notFound();
        }
      }

      if (pathname.startsWith('/font/')) {
        if (!ctx.fontFile) return notFound();
        return await fileResponse(ctx.fontFile, request);
      }

      if (pathname.startsWith('/local/')) {
        const target = pathname.slice('/local/'.length);
        if (!isAbsolute(target)) return notFound();
        return await fileResponse(target, request);
      }

      // Built renderer assets (styles.css, renderer.js, click.wav, …)
      const file = join(rendererAssetsDir(), normalize(pathname).replace(/^([/\\])+/, ''));
      if (!inside(rendererAssetsDir(), file)) return notFound();
      return await fileResponse(file, request);
    } catch {
      return notFound();
    }
  };
};

/**
 * Serve a local file with `Content-Length`, `Accept-Ranges: bytes`, and HTTP
 * `Range` (`206 Partial Content` / `416 Range Not Satisfiable`) support.
 * WKWebView / AVFoundation requires these headers when loading `.mov`/`.mp4`
 * media over a custom `WKURLSchemeHandler` protocol.
 */
async function fileResponse(file: string, request?: Request): Promise<Response> {
  const body = await readFile(file);
  const total = body.length;
  const contentType = mimeOf(file);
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
      const slice = body.subarray(parsed.start, parsed.end + 1);
      return new Response(isHead ? null : new Uint8Array(slice), {
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${parsed.start}-${parsed.end}/${total}`,
          'Content-Length': String(slice.length),
        },
      });
    }
  }

  return new Response(isHead ? null : new Uint8Array(body), {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(total),
    },
  });
}
