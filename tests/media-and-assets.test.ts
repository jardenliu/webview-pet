import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildAnimationAssetMap,
  buildAnimationUrl,
  parseByteRange,
  preferredVideoExtensions,
  resolveAnimationFile,
  shouldLoadVideoViaBlob,
} from '../src/core/media.js';
import { createAssetProtocolHandler } from '../src/host/assets.js';

describe('Media format resolution & URL helpers', () => {
  test('platform preference orders and animationFormat overrides work across darwin, win32, and linux', () => {
    expect(preferredVideoExtensions('darwin', 'auto')).toEqual(['.mov', '.mp4', '.webm']);
    expect(preferredVideoExtensions('win32', 'auto')).toEqual(['.webm', '.mov', '.mp4']);
    expect(preferredVideoExtensions('linux', 'auto')).toEqual(['.webm', '.mov', '.mp4']);
    expect(preferredVideoExtensions('linux', 'mov')).toEqual(['.mov', '.mp4', '.webm']);
    expect(preferredVideoExtensions('darwin', 'webm')).toEqual(['.webm', '.mov', '.mp4']);

    const files = new Set(['待机呼吸.webm', '待机呼吸.mov', '走路.webm']);
    expect(resolveAnimationFile('待机呼吸', files, 'darwin', 'auto')).toEqual({
      file: '待机呼吸.mov',
      ext: '.mov',
      source: 'preferred',
    });
    expect(resolveAnimationFile('走路', files, 'darwin', 'auto')).toEqual({
      file: '走路.webm',
      ext: '.webm',
      source: 'fallback',
    });
    expect(resolveAnimationFile('待机呼吸.webm', files, 'darwin', 'auto')).toEqual({
      file: '待机呼吸.webm',
      ext: '.webm',
      source: 'explicit',
    });

    const { assetMap, fallbacks } = buildAnimationAssetMap(['待机呼吸', '走路', '缺失'], files, 'darwin', 'auto');
    expect(assetMap).toEqual({ 待机呼吸: '待机呼吸.mov', 走路: '走路.webm' });
    expect(fallbacks.map((f) => f.anim)).toEqual(['走路']);
    expect(buildAnimationUrl('anim/bean/', '待机呼吸', assetMap)).toBe('anim/bean/' + encodeURIComponent('待机呼吸.mov'));
  });

  test('shouldLoadVideoViaBlob targets pet:// .mov/.mp4 on macOS WKWebView without affecting http(s) or webm', () => {
    const page = 'pet://localhost/index.html';
    expect(shouldLoadVideoViaBlob('anim/bean/a.mov', page, true)).toBe(true);
    expect(shouldLoadVideoViaBlob('anim/bean/a.webm', page, true)).toBe(false);
    expect(shouldLoadVideoViaBlob('https://cdn.example.com/a.mov', page, true)).toBe(false);
    expect(shouldLoadVideoBlobSafe('anim/bean/a.mov', page, false)).toBe(true);
  });

  test('parseByteRange handles standard, suffix, open-ended, and invalid ranges', () => {
    expect(parseByteRange(null, 100)).toBeNull();
    expect(parseByteRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange('bytes=50-', 100)).toEqual({ start: 50, end: 99 });
    expect(parseByteRange('bytes=-20', 100)).toEqual({ start: 80, end: 99 });
    expect(parseByteRange('bytes=100-120', 100)).toBe('invalid');
    expect(parseByteRange('bytes=-0', 100)).toBe('invalid');
  });

  test('asset protocol serves stage HTML/CSS/JS, animations with Range 206/416, built-in click.wav, and blocks path traversal', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'webview-pet-assets-'));
    try {
      writeFileSync(join(tmp, '待机呼吸.mov'), Buffer.from('0123456789abcdef'));
      writeFileSync(join(tmp, '待机呼吸.webm'), Buffer.from('WEBM-PAYLOAD-123'));
      writeFileSync(join(tmp, '仅webm.webm'), Buffer.from('ONLY-WEBM'));

      const handler = createAssetProtocolHandler({
        defaultPlatform: 'darwin',
        resolvePet: () => ({
          assetsDir: tmp,
          fontFile: null,
          platform: 'darwin',
          animationFormat: 'auto',
        }),
      });

      // Static stage page & built-in sound
      const html = await handler(new Request('pet://localhost/index.html'));
      expect(html.status).toBe(200);
      expect(html.headers.get('content-type')).toContain('text/html');

      const sound = await handler(new Request('pet://localhost/sound/click.wav'));
      expect(sound.status).toBe(200);
      expect(sound.headers.get('content-type')).toBe('audio/wav');

      // Resolved animation with HTTP Range 206 & 416
      const full = await handler(new Request('pet://localhost/anim/bean/' + encodeURIComponent('待机呼吸')));
      expect(full.status).toBe(200);
      expect(full.headers.get('content-type')).toBe('video/quicktime');
      expect(await full.text()).toBe('0123456789abcdef');

      const slice = await handler(
        new Request('pet://localhost/anim/bean/' + encodeURIComponent('待机呼吸.mov'), {
          headers: { Range: 'bytes=2-5' },
        }),
      );
      expect(slice.status).toBe(206);
      expect(slice.headers.get('content-range')).toBe('bytes 2-5/16');
      expect(await slice.text()).toBe('2345');

      const badRange = await handler(
        new Request('pet://localhost/anim/bean/' + encodeURIComponent('待机呼吸.mov'), {
          headers: { Range: 'bytes=99-120' },
        }),
      );
      expect(badRange.status).toBe(416);

      // Fallback on macOS when only .webm exists
      const fb = await handler(new Request('pet://localhost/anim/bean/' + encodeURIComponent('仅webm')));
      expect(fb.status).toBe(200);
      expect(fb.headers.get('content-type')).toBe('video/webm');

      // Path traversal blocked
      const traversal = await handler(new Request('pet://localhost/anim/..%2Fetc%2Fpasswd'));
      expect(traversal.status).toBe(404);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

function shouldLoadVideoBlobSafe(url: string, page: string, mac: boolean): boolean {
  return shouldLoadVideoViaBlob(url, page, mac);
}
