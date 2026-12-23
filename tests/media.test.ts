import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildAnimationAssetMap,
  buildAnimationUrl,
  collectAnimationNames,
  defaultVideoExtension,
  getVideoExtension,
  hasVideoExtension,
  isMacPlatform,
  mimeTypeForVideoExt,
  parseByteRange,
  preferredVideoExtensions,
  preferredVideoFormat,
  resolveAnimationFile,
  shouldLoadVideoViaBlob,
  stripVideoExtension,
} from '../src/shared/media.js';
import type { PetConfig, RendererConfig } from '../src/shared/types.js';
import { createAssetHandler } from '../src/host/assets.js';
import { Pet } from '../src/host/pet.js';

describe('media format helpers', () => {
  test('extension detection and stripping', () => {
    expect(hasVideoExtension('待机呼吸.mov')).toBe(true);
    expect(hasVideoExtension('待机呼吸.WEBM')).toBe(true);
    expect(hasVideoExtension('待机呼吸.mp4?t=1')).toBe(true);
    expect(hasVideoExtension('待机呼吸')).toBe(false);

    expect(getVideoExtension('待机呼吸.mov')).toBe('.mov');
    expect(getVideoExtension('https://example.com/a.MP4#top')).toBe('.mp4');
    expect(getVideoExtension('待机呼吸.webm')).toBe('.webm');
    expect(getVideoExtension('待机呼吸')).toBeNull();

    expect(stripVideoExtension('待机呼吸.mov')).toBe('待机呼吸');
    expect(stripVideoExtension('待机呼吸.webm')).toBe('待机呼吸');
    expect(stripVideoExtension('待机呼吸')).toBe('待机呼吸');
  });

  test('platform preference orders', () => {
    expect(isMacPlatform('darwin')).toBe(true);
    expect(isMacPlatform('win32')).toBe(false);
    expect(isMacPlatform('linux')).toBe(false);

    expect(preferredVideoExtensions('darwin')).toEqual(['.mov', '.mp4', '.webm']);
    expect(preferredVideoExtensions('win32')).toEqual(['.webm', '.mov', '.mp4']);
    expect(preferredVideoExtensions('linux')).toEqual(['.webm', '.mov', '.mp4']);
    expect(preferredVideoExtensions('linux', 'mov')).toEqual(['.mov', '.mp4', '.webm']);
    expect(preferredVideoExtensions('darwin', 'webm')).toEqual(['.webm', '.mov', '.mp4']);

    expect(defaultVideoExtension('darwin')).toBe('.mov');
    expect(defaultVideoExtension('win32')).toBe('.webm');
    expect(defaultVideoExtension('linux', 'mov')).toBe('.mov');
    expect(preferredVideoFormat('darwin')).toBe('mov');
    expect(preferredVideoFormat('win32')).toBe('webm');

    expect(mimeTypeForVideoExt('.mov')).toBe('video/quicktime');
    expect(mimeTypeForVideoExt('.mp4')).toBe('video/mp4');
    expect(mimeTypeForVideoExt('.webm')).toBe('video/webm');
  });

  test('resolveAnimationFile picks .mov on darwin and .webm on win32/linux', () => {
    const both = new Set(['待机呼吸.webm', '待机呼吸.mov', '走路.webm']);

    expect(resolveAnimationFile('待机呼吸', both, 'darwin')).toEqual({
      file: '待机呼吸.mov',
      ext: '.mov',
      source: 'preferred',
    });
    expect(resolveAnimationFile('待机呼吸', both, 'win32')).toEqual({
      file: '待机呼吸.webm',
      ext: '.webm',
      source: 'preferred',
    });
    expect(resolveAnimationFile('待机呼吸', both, 'linux')).toEqual({
      file: '待机呼吸.webm',
      ext: '.webm',
      source: 'preferred',
    });

    // Falls back gracefully on darwin when only .webm exists
    expect(resolveAnimationFile('走路', both, 'darwin')).toEqual({
      file: '走路.webm',
      ext: '.webm',
      source: 'fallback',
    });

    // Falls back gracefully on win32 when only .mov exists
    const movOnly = new Set(['点击开心.mov']);
    expect(resolveAnimationFile('点击开心', movOnly, 'win32')).toEqual({
      file: '点击开心.mov',
      ext: '.mov',
      source: 'fallback',
    });

    // Explicit extension is respected
    expect(resolveAnimationFile('待机呼吸.webm', both, 'darwin')).toEqual({
      file: '待机呼吸.webm',
      ext: '.webm',
      source: 'explicit',
    });
    expect(resolveAnimationFile('待机呼吸.mov', both, 'darwin')).toEqual({
      file: '待机呼吸.mov',
      ext: '.mov',
      source: 'explicit',
    });

    // Missing animation returns null
    expect(resolveAnimationFile('不存在', both, 'darwin')).toBeNull();
  });

  test('collectAnimationNames and buildAnimationAssetMap cover all pools', () => {
    const anims = {
      idle: ['待机'],
      turn: ['转向'],
      drag: ['拖拽'],
      clicks: ['点击'],
      moves: {
        default: { minDist: 50, maxDist: 200, margin: 20, leadSec: 0.5, tailSec: 0.5 },
        actions: [{ name: '走路' }],
      },
      categories: [{ id: '小动作', weight: 20, actions: ['哼歌'] }],
      events: { whisper: ['哼歌'], status: [['思考', '干活'], '完成'] },
      sleep: [{ start: ['入睡'], loop: ['沉睡'], end: ['醒来'] }],
    };
    const names = collectAnimationNames(anims);
    expect(new Set(names)).toEqual(
      new Set(['待机', '转向', '拖拽', '点击', '走路', '哼歌', '思考', '干活', '完成', '入睡', '沉睡', '醒来']),
    );

    const files = new Set(['待机.webm', '待机.mov', '走路.mov', '入睡.webm']);
    const { assetMap, fallbacks } = buildAnimationAssetMap(['待机', '走路', '入睡', '缺失'], files, 'darwin');
    expect(assetMap).toEqual({
      待机: '待机.mov',
      走路: '走路.mov',
      入睡: '入睡.webm',
    });
    expect(fallbacks).toEqual([{ anim: '入睡', resolved: { file: '入睡.webm', ext: '.webm', source: 'fallback' } }]);
  });

  test('buildAnimationUrl resolves mapped, explicit, dynamic, and custom base URLs', () => {
    const map = { 待机: '待机.mov' };
    expect(buildAnimationUrl('anim/', '待机', map)).toBe('anim/' + encodeURIComponent('待机.mov'));
    expect(buildAnimationUrl('anim/', '新动作', map)).toBe('anim/' + encodeURIComponent('新动作'));
    expect(buildAnimationUrl('anim/', '走路.mov', map)).toBe('anim/' + encodeURIComponent('走路.mov'));
    expect(buildAnimationUrl('https://cdn.example.com/', '待机', undefined, '.mov')).toBe(
      'https://cdn.example.com/' + encodeURIComponent('待机') + '.mov',
    );
  });

  test('shouldLoadVideoViaBlob targets custom pet:// mov/mp4 without touching webm or http(s)', () => {
    const page = 'pet://localhost/index.html';
    expect(shouldLoadVideoViaBlob('anim/%E5%BE%85%E6%9C%BA.mov', page, true)).toBe(true);
    expect(shouldLoadVideoViaBlob('anim/%E5%BE%85%E6%9C%BA.mp4', page, true)).toBe(true);
    expect(shouldLoadVideoViaBlob('anim/%E5%BE%85%E6%9C%BA.webm', page, true)).toBe(false);
    expect(shouldLoadVideoViaBlob('anim/%E6%96%B0%E5%8A%A8%E4%BD%9C', page, true)).toBe(true);
    expect(shouldLoadVideoViaBlob('anim/%E6%96%B0%E5%8A%A8%E4%BD%9C', page, false)).toBe(false);
    expect(shouldLoadVideoViaBlob('https://example.com/a.mov', page, true)).toBe(false);
    expect(shouldLoadVideoViaBlob('blob:uuid-123', page, true)).toBe(false);
    expect(shouldLoadVideoViaBlob('data:video/quicktime;base64,AAA', page, true)).toBe(false);
  });

  test('parseByteRange handles valid, suffix, open-ended, and unsatisfiable ranges', () => {
    expect(parseByteRange(null, 100)).toBeNull();
    expect(parseByteRange('items=0-10', 100)).toBeNull();
    expect(parseByteRange('bytes=0-1', 100)).toEqual({ start: 0, end: 1 });
    expect(parseByteRange('bytes=20-999', 100)).toEqual({ start: 20, end: 99 });
    expect(parseByteRange('bytes=50-', 100)).toEqual({ start: 50, end: 99 });
    expect(parseByteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange('bytes=0-0', 0)).toBe('invalid');
    expect(parseByteRange('bytes=100-110', 100)).toBe('invalid');
    expect(parseByteRange('bytes=50-20', 100)).toBe('invalid');
    expect(parseByteRange('bytes=-0', 100)).toBe('invalid');
    expect(parseByteRange('bytes=-', 100)).toBe('invalid');
  });
});

describe('asset protocol handler (MOV + Range 206)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'webview-pet-assets-'));
  writeFileSync(join(tmp, '待机呼吸.mov'), Buffer.from('0123456789abcdef'));
  writeFileSync(join(tmp, '待机呼吸.webm'), Buffer.from('WEBM-DATA-12345'));
  writeFileSync(join(tmp, '仅webm.webm'), Buffer.from('ONLY-WEBM-BYTES'));
  writeFileSync(join(tmp, '仅mov.mov'), Buffer.from('ONLY-MOV-BYTES!!'));

  const dummyConfig = (): RendererConfig => ({
    petId: 'test',
    petName: '测试',
    size: 420,
    physics: {
      gravity: 1400,
      restitution: 0.78,
      groundFriction: 2.5,
      ceilingBounce: true,
      throwPower: 1,
      petCollision: true,
      confineToScreen: false,
    },
    assetBase: 'anim/',
    animations: { idle: ['待机呼吸'] },
    animationWeights: { idle: 100, turn: 0, move: 0 },
    hitBox: { x0: 200, y0: 50, x1: 440, y1: 335 },
    font: { family: 'sans-serif', size: 15, file: null },
    fixed: false,
    clickSound: null,
    bubble: { durationMs: 10000, maxWidthRatio: 1.2 },
    sleepTexts: {},
    window: { width: 840, height: 600, marginL: 100, marginT: 100, marginR: 100, marginB: 100, bottomPad: 25 },
    home: { x: 100, y: 100 },
    geometry: { areas: [{ x: 0, y: 0, width: 1920, height: 1080 }], panels: [{ x: 0, y: 0, width: 1920, height: 1080 }], hull: { x: 0, y: 0, width: 1920, height: 1080 } },
    hoverReleaseMs: 400,
  });

  const macHandler = createAssetHandler({
    assetsDir: tmp,
    fontFile: null,
    config: dummyConfig,
    platform: 'darwin',
    animationFormat: 'auto',
  });

  const winHandler = createAssetHandler({
    assetsDir: tmp,
    fontFile: null,
    config: dummyConfig,
    platform: 'win32',
    animationFormat: 'auto',
  });

  test('serves explicit .mov with video/quicktime, Content-Length and Accept-Ranges', async () => {
    const res = await macHandler(new Request('pet://localhost/anim/' + encodeURIComponent('待机呼吸.mov')));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('video/quicktime');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-length')).toBe('16');
    expect(await res.text()).toBe('0123456789abcdef');
  });

  test('supports HTTP Range 206 Partial Content and 416 Range Not Satisfiable', async () => {
    const res206 = await macHandler(
      new Request('pet://localhost/anim/' + encodeURIComponent('待机呼吸.mov'), {
        headers: { Range: 'bytes=2-5' },
      }),
    );
    expect(res206.status).toBe(206);
    expect(res206.headers.get('content-range')).toBe('bytes 2-5/16');
    expect(res206.headers.get('content-length')).toBe('4');
    expect(await res206.text()).toBe('2345');

    const res416 = await macHandler(
      new Request('pet://localhost/anim/' + encodeURIComponent('待机呼吸.mov'), {
        headers: { Range: 'bytes=99-105' },
      }),
    );
    expect(res416.status).toBe(416);
    expect(res416.headers.get('content-range')).toBe('bytes */16');
  });

  test('resolves extensionless /anim/<name> to .mov on macOS and .webm on Windows', async () => {
    const macRes = await macHandler(new Request('pet://localhost/anim/' + encodeURIComponent('待机呼吸')));
    expect(macRes.status).toBe(200);
    expect(macRes.headers.get('content-type')).toBe('video/quicktime');
    expect(await macRes.text()).toBe('0123456789abcdef');

    const winRes = await winHandler(new Request('pet://localhost/anim/' + encodeURIComponent('待机呼吸')));
    expect(winRes.status).toBe(200);
    expect(winRes.headers.get('content-type')).toBe('video/webm');
    expect(await winRes.text()).toBe('WEBM-DATA-12345');

    // Dynamic fallback when only one format exists
    const macFallback = await macHandler(new Request('pet://localhost/anim/' + encodeURIComponent('仅webm')));
    expect(macFallback.status).toBe(200);
    expect(macFallback.headers.get('content-type')).toBe('video/webm');

    const winFallback = await winHandler(new Request('pet://localhost/anim/' + encodeURIComponent('仅mov')));
    expect(winFallback.status).toBe(200);
    expect(winFallback.headers.get('content-type')).toBe('video/quicktime');
  });

  test('rejects path traversal in /anim/', async () => {
    const res = await macHandler(new Request('pet://localhost/anim/..%2Fetc%2Fpasswd'));
    expect(res.status).toBe(404);
    rmSync(tmp, { recursive: true, force: true });
  });
});

describe('Pet host-side animation format resolution', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'webview-pet-pet-'));
  writeFileSync(join(tmp, '待机呼吸.webm'), 'w');
  writeFileSync(join(tmp, '待机呼吸.mov'), 'm');
  writeFileSync(join(tmp, '走路.webm'), 'w');

  const baseConfig: PetConfig = {
    id: 'bean',
    name: '小蓝豆',
    assetsDir: tmp,
    animations: {
      idle: ['待机呼吸'],
      moves: {
        default: { minDist: 80, maxDist: 200, margin: 20, leadSec: 0.5, tailSec: 0.5 },
        actions: [{ name: '走路' }],
      },
    },
  };
  const monitors = [{ scaleFactor: 1, size: { width: 1920, height: 1080 }, position: { x: 0, y: 0 } }];

  test('darwin resolves idle to .mov and falls back for .webm-only move', () => {
    const pet = new Pet(baseConfig, { monitors, platform: 'darwin' });
    expect(pet.renderer.platform).toBe('darwin');
    expect(pet.renderer.preferredFormat).toBe('mov');
    expect(pet.renderer.defaultExt).toBe('.mov');
    expect(pet.renderer.assetMap).toEqual({
      待机呼吸: '待机呼吸.mov',
      走路: '走路.webm',
    });
    pet.dispose();
  });

  test('win32 resolves to .webm', () => {
    const pet = new Pet(baseConfig, { monitors, platform: 'win32' });
    expect(pet.renderer.platform).toBe('win32');
    expect(pet.renderer.preferredFormat).toBe('webm');
    expect(pet.renderer.defaultExt).toBe('.webm');
    expect(pet.renderer.assetMap).toEqual({
      待机呼吸: '待机呼吸.webm',
      走路: '走路.webm',
    });
    pet.dispose();
  });

  test('explicit animationFormat override wins on any platform', () => {
    const pet = new Pet({ ...baseConfig, animationFormat: 'mov' }, { monitors, platform: 'win32' });
    expect(pet.renderer.preferredFormat).toBe('mov');
    expect(pet.renderer.defaultExt).toBe('.mov');
    expect(pet.renderer.assetMap).toEqual({
      待机呼吸: '待机呼吸.mov',
      走路: '走路.webm',
    });
    pet.dispose();
    rmSync(tmp, { recursive: true, force: true });
  });
});
