/**
 * Convert VP9-alpha `.webm` animations in a directory into macOS-compatible
 * HEVC-alpha `.mov` files (preserving transparency in WKWebView / Safari).
 *
 * Usage:
 *   bun run scripts/convert-to-mov.ts [assetsDir] [--out <dir>] [--force]
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2);
let srcDir = '';
let outDir = '';
let force = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === '--force' || a === '-f') {
    force = true;
  } else if (a === '--out' || a === '-o') {
    outDir = args[++i] ?? '';
  } else if (!srcDir) {
    srcDir = a;
  }
}

srcDir = resolve(srcDir || join(new URL('..', import.meta.url).pathname, 'examples/assets'));
outDir = resolve(outDir || srcDir);
await mkdir(outDir, { recursive: true });

const entries = (await readdir(srcDir)).filter((f) => f.toLowerCase().endsWith('.webm')).sort();
if (entries.length === 0) {
  console.log(`[convert:mov] no .webm files found in ${srcDir}`);
  process.exit(0);
}

let ok = 0;
let skipped = 0;
let failed = 0;

for (const file of entries) {
  const srcFile = join(srcDir, file);
  const dstFile = join(outDir, `${basename(file, '.webm')}.mov`);
  if (!force && existsSync(dstFile)) {
    console.log(`[convert:mov] skip (exists): ${basename(dstFile)}`);
    skipped++;
    continue;
  }

  // `-c:v libvpx-vp9` before `-i` is required so ffmpeg decodes WebM VP9 alpha.
  const hevc = Bun.spawn(
    [
      'ffmpeg',
      '-y',
      '-v',
      'error',
      '-c:v',
      'libvpx-vp9',
      '-i',
      srcFile,
      '-pix_fmt',
      'bgra',
      '-c:v',
      'hevc_videotoolbox',
      '-q:v',
      '60',
      '-alpha_quality',
      '0.8',
      '-tag:v',
      'hvc1',
      '-allow_sw',
      '1',
      '-movflags',
      '+faststart',
      '-an',
      dstFile,
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  const code = await hevc.exited;
  if (code === 0) {
    console.log(`[convert:mov] ok (HEVC-alpha): ${basename(dstFile)}`);
    ok++;
    continue;
  }
  await new Response(hevc.stderr).text();

  const prores = Bun.spawn(
    [
      'ffmpeg',
      '-y',
      '-v',
      'error',
      '-c:v',
      'libvpx-vp9',
      '-i',
      srcFile,
      '-c:v',
      'prores_ks',
      '-profile:v',
      '4444',
      '-pix_fmt',
      'yuva444p10le',
      '-movflags',
      '+faststart',
      '-an',
      dstFile,
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  const pCode = await prores.exited;
  const pErr = await new Response(prores.stderr).text();
  if (pCode === 0) {
    console.log(`[convert:mov] ok (ProRes 4444): ${basename(dstFile)}`);
    ok++;
  } else {
    console.error(`[convert:mov] failed: ${file}`, pErr.slice(-300));
    failed++;
  }
}

console.log(`[convert:mov] done — ${ok} converted, ${skipped} skipped, ${failed} failed → ${outDir}`);
if (failed > 0) process.exit(1);
