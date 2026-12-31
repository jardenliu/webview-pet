/**
 * Declarative dual-buffer transparent video player.
 * Supports VP9-alpha `.webm` and macOS WKWebView HEVC-alpha `.mov` (with Blob
 * URL fast path to avoid AppleCoreMedia custom-protocol stalls).
 */
import {
  ASSET_LOAD_TIMEOUT_MS,
  SQ_DURATION_MS,
  SQ_SQUASH,
} from '../core/constants.js';
import {
  getVideoExtension,
  mimeTypeForVideoExt,
  shouldLoadVideoViaBlob,
} from '../core/media.js';
import { squashScale } from '../core/physics.js';
import type { Facing, VideoPlaybackState } from '../types.js';

export interface VideoPlayerCallbacks {
  onEnded(seq: number, name: string, source: 'name' | 'url'): void;
  onDuration(seq: number, durationSec: number): void;
  onError(seq: number, reason: string): void;
}

export class DualVideoPlayer {
  readonly elA: HTMLVideoElement;
  readonly elB: HTMLVideoElement;

  private front = 0;
  private facing: Facing = 'left';
  private squashFactor = 1;
  private gen = 0;
  private readonly isMacWebKit: boolean;
  private readonly blobUrls = new WeakMap<HTMLVideoElement, string>();
  private readonly aborts = new WeakMap<HTMLVideoElement, AbortController>();
  private readonly cleanups = new WeakMap<HTMLVideoElement, () => void>();
  private squashRaf = 0;
  private squashToken = 0;
  private activeState: VideoPlaybackState | null = null;

  constructor(stageEl: HTMLElement, isMacWebKit: boolean, private readonly cb: VideoPlayerCallbacks) {
    this.isMacWebKit = isMacWebKit;
    this.elA = document.createElement('video');
    this.elB = document.createElement('video');
    for (const v of [this.elA, this.elB]) {
      v.muted = true;
      v.autoplay = true;
      v.playsInline = true;
      v.setAttribute('muted', '');
      v.setAttribute('playsinline', '');
      stageEl.appendChild(v);
    }
  }

  setFacing(facing: Facing): void {
    this.facing = facing;
    this.applyTransforms();
  }

  play(state: VideoPlaybackState): void {
    const gen = ++this.gen;
    this.activeState = state;
    const targetUrl = state.url;
    const useBlob = shouldLoadVideoViaBlob(targetUrl, window.location.href, this.isMacWebKit);
    const el = this.front === 0 ? this.elB : this.elA;
    el.loop = state.loop;
    el.muted = true;
    el.autoplay = true;
    this.clearLoadState(el);

    let settled = false;
    const fail = (reason: string) => {
      if (settled || gen !== this.gen) return;
      settled = true;
      window.clearTimeout(timeoutId);
      this.cb.onError(state.seq, reason);
    };
    const timeoutId = window.setTimeout(() => fail('asset-load-timeout'), ASSET_LOAD_TIMEOUT_MS);

    const commit = (src: string, blobUrl: string | null) => {
      if (gen !== this.gen) {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        return;
      }
      const onReady = () => {
        if (settled || gen !== this.gen) return;
        settled = true;
        window.clearTimeout(timeoutId);
        el.removeEventListener('loadeddata', onReady);
        el.onerror = null;
        this.cleanups.delete(el);

        const old = this.front === 0 ? this.elA : this.elB;
        el.classList.add('is-front');
        if (old && old !== el) {
          old.classList.remove('is-front');
          old.onended = null;
          old.pause();
        }
        this.front = this.front === 0 ? 1 : 0;
        el.onended = state.loop ? null : () => {
          if (this.activeState?.seq === state.seq) {
            this.cb.onEnded(state.seq, state.anim, state.source);
          }
        };
        const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        if (dur > 0) this.cb.onDuration(state.seq, dur);
        this.applyTransforms();
        if (state.squash) this.startSquash(SQ_SQUASH);
        el.play()?.catch(() => {
          this.cb.onError(state.seq, 'play-rejected');
        });
      };

      const onErr = () => fail('decode-error');
      this.cleanups.set(el, () => {
        el.removeEventListener('loadeddata', onReady);
        el.onerror = null;
        window.clearTimeout(timeoutId);
      });
      el.onerror = onErr;
      el.addEventListener('loadeddata', onReady);
      this.setSource(el, src, blobUrl);
      el.load();
      if (!blobUrl && el.readyState >= 2 && Boolean(el.currentSrc) && el.currentSrc === el.src) {
        onReady();
      }
    };

    if (useBlob) {
      const controller = new AbortController();
      this.aborts.set(el, controller);
      fetch(targetUrl, { signal: controller.signal })
        .then(async (resp) => {
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          const raw = await resp.blob();
          if (gen !== this.gen) return;
          const headerType = resp.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
          const ext = getVideoExtension(targetUrl);
          const mime =
            headerType && headerType.startsWith('video/')
              ? headerType
              : ext
                ? mimeTypeForVideoExt(ext)
                : 'video/quicktime';
          const objectUrl = URL.createObjectURL(new Blob([raw], { type: mime }));
          this.aborts.delete(el);
          commit(objectUrl, objectUrl);
        })
        .catch((err) => {
          this.aborts.delete(el);
          if ((err as { name?: string })?.name === 'AbortError') return;
          fail('fetch-error');
        });
      return;
    }

    commit(targetUrl, null);
  }

  startSquash(depth = SQ_SQUASH): void {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const token = ++this.squashToken;
    if (this.squashRaf) cancelAnimationFrame(this.squashRaf);
    const t0 = performance.now();
    const step = () => {
      if (this.squashToken !== token) return;
      const u = Math.min((performance.now() - t0) / SQ_DURATION_MS, 1);
      this.squashFactor = squashScale(u, depth);
      this.applyTransforms();
      if (u < 1) {
        this.squashRaf = requestAnimationFrame(step);
      } else {
        this.squashFactor = 1;
        this.squashRaf = 0;
        this.applyTransforms();
      }
    };
    this.squashRaf = requestAnimationFrame(step);
  }

  dispose(): void {
    this.squashToken++;
    if (this.squashRaf) {
      cancelAnimationFrame(this.squashRaf);
      this.squashRaf = 0;
    }
    for (const el of [this.elA, this.elB]) {
      this.clearLoadState(el);
      const blob = this.blobUrls.get(el);
      if (blob) {
        URL.revokeObjectURL(blob);
        this.blobUrls.delete(el);
      }
      el.pause();
    }
  }

  private applyTransforms(): void {
    const parts: string[] = [];
    if (this.facing === 'right') parts.push('scaleX(-1)');
    if (Math.abs(this.squashFactor - 1) > 0.001) parts.push(`scaleY(${this.squashFactor.toFixed(4)})`);
    const tf = parts.join(' ');
    this.elA.style.transform = tf;
    this.elB.style.transform = tf;
  }

  private setSource(el: HTMLVideoElement, src: string, nextBlobUrl: string | null): void {
    el.src = src;
    const prevBlob = this.blobUrls.get(el);
    if (nextBlobUrl) this.blobUrls.set(el, nextBlobUrl);
    else this.blobUrls.delete(el);
    if (prevBlob && prevBlob !== nextBlobUrl) URL.revokeObjectURL(prevBlob);
  }

  private clearLoadState(el: HTMLVideoElement): void {
    const abort = this.aborts.get(el);
    if (abort) {
      abort.abort();
      this.aborts.delete(el);
    }
    const cleanup = this.cleanups.get(el);
    if (cleanup) {
      cleanup();
      this.cleanups.delete(el);
    }
  }
}
