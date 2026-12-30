/**
 * PetSprite — the renderer-side pet body: dual-buffer webm/mov playback, the random
 * animation chain, drag/throw physics, the speech bubble and the context menu.
 *
 * Coordinates: motion math runs in physical pixels (screen space); DOM layout
 * is percentage-based so it is scale-factor independent; pointer coordinates
 * (CSS px) are converted at the boundary via devicePixelRatio.
 */
import {
  ASSET_LOAD_TIMEOUT_MS,
  BUBBLE_DURATION_MS,
  CANVAS_H,
  CANVAS_W,
  CLICK_SOUND_MS,
  CLICK_SOUND_VOLUME,
  CROSSFADE_MS,
  DEAD_ZONE_SPEED,
  DEFAULT_HIT_BOX,
  DEFAULT_THROW_SENSITIVITY,
  DRAG_THRESHOLD,
  FLIGHT_REPORT_MS,
  MAX_STEP_DT,
  MAX_THROW_SPEED,
  MIN_SPAN_MS,
  MIN_THROW_DRAG_DIST,
  RELEASE_IDLE_MS,
  RELEASE_STALE_MS,
  RELEASE_WINDOW_MS,
  SLEEP_REFUSE_MS,
  SLINGSHOT_DOUBLE_MS,
  SLINGSHOT_MAX_CLICK_MS,
  SLINGSHOT_MIN_PULL_RATIO,
  SQ_DURATION_MS,
  SQ_HARD_SPEED,
  SQ_MAX_SQUASH,
  SQ_SOFT_SPEED,
  SQ_SQUASH,
  TERMINAL_BUBBLE_DURATION_MS,
} from '../shared/constants.js';
import {
  clampBoxToRegion,
  clampPointToRegion,
  bodyPixelBox,
  collidePet,
  dragSpringStep,
  estimateReleaseVelocity,
  landingSquash,
  normalizeThrowSensitivity,
  pullAngle,
  rectsOverlap,
  resolveRect,
  screenOfBox,
  slingshotPower,
  slingshotVelocity,
  softClampSpeed,
  springStep,
  squashScale,
  throwFrame,
  throwSpace,
  throwVelocity,
  throwVisualPose,
  trimTrail,
  type DragSample,
  type Rect,
  type ThrowSpace,
  type ThrowState,
} from '../shared/physics.js';
import {
  anchorPixel,
  computeVisibleWindowBounds,
  planMove,
  resolveMenuPosition,
  resolveSubmenuPosition,
  type LocalBounds,
  type MovePlan,
} from '../shared/motion.js';
import {
  buildAnimationUrl,
  getVideoExtension,
  mimeTypeForVideoExt,
  shouldLoadVideoViaBlob,
} from '../shared/media.js';
import {
  isEventAnim,
  nextStatusAnim,
  pick,
  pickCategoryAction,
  pickSlot,
  rollKind,
} from '../shared/pickers.js';
import type {
  ClickThroughMode,
  DisplayGeometry,
  Facing,
  HostCommand,
  MenuNode,
  MovePayload,
  RendererConfig,
  ScreenWorkArea,
  SleepPayload,
} from '../shared/types.js';

declare global {
  interface Window {
    __PET_CONFIG__?: RendererConfig;
    __petDispatch__?: (cmd: HostCommand) => void;
    ipc?: { postMessage: (msg: string) => void };
    webviewjs?: { startDragging: () => void };
  }
}

interface PendingMove {
  plan: MovePlan;
  dir: 1 | -1;
  leadSec: number;
  tailSec: number;
}

interface SayState {
  text: string;
  image?: string;
  expiresAt: number | null; // null = persistent until replaced
}

export class PetSprite {
  readonly config: RendererConfig;

  // ── DOM ────────────────────────────────────────────────────────────────────
  private readonly root: HTMLElement;
  private readonly stage: HTMLElement;
  private readonly hitEl: HTMLElement;
  private readonly bubbleEl: HTMLElement;
  private readonly menuEl: HTMLElement;
  private readonly videoA: HTMLVideoElement;
  private readonly videoB: HTMLVideoElement;
  private clickAudio: HTMLAudioElement | null = null;
  private lastClickSoundAt = 0;

  // ── Layout (physical px) ───────────────────────────────────────────────────
  size = 0;
  height = 0;
  halfW = 0;
  halfH = 0;
  bottomPad = 0;
  winH = 0;
  margin: { t: number; r: number; b: number; l: number } = { t: 0, r: 0, b: 0, l: 0 };
  hitRect: { x: number; y: number; w: number; h: number } = { x: 0, y: 0, w: 0, h: 0 };
  sideAllow = 0;
  topAllow = 0;
  throwAcrossScreens: boolean;
  throwSensitivity: number;
  logicalSpace: boolean;
  motionScale: number;

  // ── Position & facing (physical px, screen space) ──────────────────────────
  pos: { x: number; y: number } | null = null;
  private _facing: Facing = 'left';
  customPos: { rx: number; ry: number } | null = null;

  // ── Playback ───────────────────────────────────────────────────────────────
  private front = 0;
  private gen = 0;
  private pending: { anim: string; url?: string; once: boolean; gen: number } | null = null;
  private pendingSquash = false;
  anim = '';
  private once = true;
  private lastSource: 'name' | 'url' = 'name';
  private playback: string | null = null;
  private frozen = false;
  private readonly isMacWebKit: boolean;
  private readonly blobUrls = new WeakMap<HTMLVideoElement, string>();
  private readonly loadAborts = new WeakMap<HTMLVideoElement, AbortController>();
  private readonly loadCleanups = new WeakMap<HTMLVideoElement, () => void>();

  // ── Sleep state machine ────────────────────────────────────────────────────
  sleeping = false;
  private sleepSet: SleepPayload | null = null;
  private sleepPhase: 'start' | 'loop' | 'end' | null = null;

  // ── Status (external state linkage) ────────────────────────────────────────
  private statusLevel: number | null = null;
  private statusTerminal = false;
  private statusText: string | null = null;

  // ── Bubble ─────────────────────────────────────────────────────────────────
  private sayState: SayState | null = null;
  private bubbleTimer: number | null = null;

  // ── Motion drivers ─────────────────────────────────────────────────────────
  private pendingMove: PendingMove | null = null;
  private moveRef = 0;
  private moveToken = 0;
  private dragFollowRef = 0;
  private dragFollowToken = 0;
  private dragTarget: { x: number; y: number } | null = null;
  private dragVel = { vx: 0, vy: 0 };
  private throwRef = 0;
  private throwToken = 0;
  throwState: ThrowState | null = null;
  private throwTiltDeg = 0;
  private tiltSettleRef = 0;
  private tiltSettleToken = 0;
  private posFollowRef = 0;
  private posFollowToken = 0;
  private squashRef = 0;
  private squashToken = 0;
  private lastFlightReport = 0;
  private poseTimer: number | null = null;
  private space: ThrowSpace | null = null;
  private geometry: DisplayGeometry;

  // ── Input state ────────────────────────────────────────────────────────────
  private dragState: {
    active: boolean;
    dragging: boolean;
    hadMenuOpen?: boolean;
    sx: number;
    sy: number;
    petX: number;
    petY: number;
    pressT: number;
    moveT: number;
    moveX: number;
    moveY: number;
    sling?: boolean;
    anchorX?: number;
    anchorY?: number;
  } = { active: false, dragging: false, sx: 0, sy: 0, petX: 0, petY: 0, pressT: 0, moveT: 0, moveX: 0, moveY: 0 };
  private dragTrail: DragSample[] = [];
  private lastPointer: { x: number; y: number } | null = null;
  private pendingWindowPos: { x: number; y: number } | null = null;
  private lastMoveSentAt = -Infinity;
  private lastPressAt = -Infinity;
  private justDragged = false;
  private menuOpen = false;
  private inputBusyFlag = false;
  private interactiveFlag = false;

  constructor(config: RendererConfig) {
    this.config = config;
    this.size = config.size;
    this.height = (this.size * 9) / 16;
    this.halfW = this.size / 2;
    this.halfH = this.height / 2;
    this.bottomPad = config.window.bottomPad;
    this.winH = this.height + this.bottomPad;
    this.margin = {
      t: config.window.marginT,
      r: config.window.marginR,
      b: config.window.marginB,
      l: config.window.marginL,
    };
    this.geometry = config.geometry;
    this.recomputeLayoutMetrics();
    this.throwAcrossScreens = config.throwAcrossScreens ?? !config.physics.confineToScreen;
    this.throwSensitivity = normalizeThrowSensitivity(
      config.throwSensitivity ?? config.physics.throwSensitivity,
      DEFAULT_THROW_SENSITIVITY,
    );
    this.logicalSpace = config.logicalSpace === true;
    this.motionScale = config.motionScale && config.motionScale > 0 ? config.motionScale : 1;

    this.root = document.getElementById('pet-root')!;
    this.stage = document.getElementById('pet-stage')!;
    this.hitEl = document.getElementById('pet-hit')!;
    this.bubbleEl = document.getElementById('pet-bubble')!;
    this.menuEl = document.getElementById('pet-menu')!;
    this.videoA = document.getElementById('pet-vid-a') as HTMLVideoElement;
    this.videoB = document.getElementById('pet-vid-b') as HTMLVideoElement;

    const isMac = config.platform
      ? config.platform === 'darwin'
      : /Mac/i.test(navigator.platform || navigator.userAgent);
    const isWebKit = /AppleWebKit/i.test(navigator.userAgent) && !/Chrome|Chromium|Edg/i.test(navigator.userAgent);
    this.isMacWebKit = isMac && isWebKit;

    this.applyLayout();
    this.bindEvents();
  }

  // ── Layout ─────────────────────────────────────────────────────────────────

  private recomputeLayoutMetrics(): void {
    const config = this.config;
    this.size = config.size;
    this.height = (this.size * 9) / 16;
    this.halfW = this.size / 2;
    this.halfH = this.height / 2;
    this.bottomPad = config.window.bottomPad;
    this.winH = this.height + this.bottomPad;
    this.margin = {
      t: config.window.marginT,
      r: config.window.marginR,
      b: config.window.marginB,
      l: config.window.marginL,
    };
    const hb = config.hitBox ?? DEFAULT_HIT_BOX;
    // Hit rect in window-relative physical px (includes the stage bottomPad shift).
    this.hitRect = {
      x: (hb.x0 / CANVAS_W) * this.size,
      y: this.bottomPad + (hb.y0 / CANVAS_H) * this.height,
      w: ((hb.x1 - hb.x0) / CANVAS_W) * this.size,
      h: ((hb.y1 - hb.y0) / CANVAS_H) * this.height,
    };
    this.sideAllow = (hb.x0 / CANVAS_W) * this.size;
    this.topAllow = config.window.topAllow ?? (this.bottomPad + (hb.y0 / CANVAS_H) * this.height);
  }

  /** Percentage layout: physical metrics become fractions of the viewport. */
  private applyLayout(): void {
    const winW = this.size + this.margin.l + this.margin.r;
    const winH = this.winH + this.margin.t + this.margin.b;
    const dpr = window.devicePixelRatio || 1;
    const pct = (v: number, total: number) => `${((v / total) * 100).toFixed(4)}%`;

    this.stage.style.left = pct(this.margin.l, winW);
    this.stage.style.top = pct(this.margin.t, winH);
    this.stage.style.width = pct(this.size, winW);
    this.stage.style.height = pct(this.height, winH);
    // The stage sits shifted down by bottomPad at rest (feet stay visible).
    this.stage.style.setProperty('--bottom-pad-ratio', `${(((this.bottomPad / this.height) * 100) || 0).toFixed(4)}%`);
    this.applyStageTransform();

    const hx = this.margin.l + this.hitRect.x;
    const hy = this.margin.t + this.hitRect.y;
    this.hitEl.style.left = pct(hx, winW);
    this.hitEl.style.top = pct(hy, winH);
    this.hitEl.style.width = pct(this.hitRect.w, winW);
    this.hitEl.style.height = pct(this.hitRect.h, winH);

    const rootStyle = this.root.style;
    rootStyle.setProperty('--pet-font', this.config.font.family);
    rootStyle.setProperty('--pet-font-size', `${((this.config.font.size / winW) * 100).toFixed(3)}vw`);
    rootStyle.setProperty('--bubble-max-w', `${((this.config.bubble.maxWidthRatio * this.size) / winW * 100).toFixed(3)}vw`);
    // Anchor the bubble just above the stage (which sits marginT+bottomPad down),
    // reserve room below the pet when flipped down near the top edge, and provide
    // a compact-above anchor in the transparent upper band above the pet's blue head
    // when marginT is compact (e.g. Windows) and there is no room below.
    const bubbleBottom = winH - this.margin.t - this.bottomPad + 8;
    rootStyle.setProperty('--bubble-bottom', `${((bubbleBottom / winH) * 100).toFixed(3)}%`);
    const bubbleTop = this.margin.t + this.height + this.bottomPad + 8;
    rootStyle.setProperty('--bubble-top', pct(bubbleTop, winH));
    const headTopY = this.margin.t + this.bottomPad + this.topAllow;
    rootStyle.setProperty('--bubble-compact-bottom', pct(Math.max(0, winH - headTopY + 4), winH));
    void dpr;
  }

  private bindEvents(): void {
    this.hitEl.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e, true));
    window.addEventListener('mousemove', (e) => this.onMouseMove(e));
    this.hitEl.addEventListener('click', (e) => this.onClick(e));
    window.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    window.addEventListener('blur', () => this.onWindowBlur());
    window.addEventListener('beforeunload', () => this.dispose());
  }

  // ── Bridge helpers ─────────────────────────────────────────────────────────

  private emit(type: string, payload: unknown): void {
    try {
      window.ipc?.postMessage(JSON.stringify([type, payload]));
    } catch {
      /* bridge not ready */
    }
  }

  // ── Facing ─────────────────────────────────────────────────────────────────

  get facing(): Facing {
    return this._facing;
  }

  set facing(next: Facing) {
    const value = next === 'right' ? 'right' : 'left';
    if (this._facing === value) return;
    this._facing = value;
    this.markPoseDirty();
    this.applyVideoTransform();
  }

  private applyStageTransform(): void {
    const pad = this.stage.classList.contains('is-held')
      ? '0%'
      : `${((this.bottomPad / this.height) * 100).toFixed(4)}%`;
    const hasTilt = Math.abs(this.throwTiltDeg) > 0.05;
    this.stage.style.transformOrigin = hasTilt ? '50% 65%' : '';
    this.stage.style.transform = `translateY(${pad})${hasTilt ? ` rotate(${this.throwTiltDeg.toFixed(2)}deg)` : ''}`;
  }

  private setThrowTilt(deg: number): void {
    const normalized = Math.abs(deg) < 0.05 ? 0 : deg;
    if (Math.abs(this.throwTiltDeg - normalized) < 0.05) {
      if (normalized === 0 && this.throwTiltDeg !== 0) {
        this.throwTiltDeg = 0;
        this.applyStageTransform();
      }
      return;
    }
    this.throwTiltDeg = normalized;
    this.applyStageTransform();
  }

  private settleTiltToZero(): void {
    this.tiltSettleToken++;
    if (this.tiltSettleRef) {
      cancelAnimationFrame(this.tiltSettleRef);
      this.tiltSettleRef = 0;
    }
    if (Math.abs(this.throwTiltDeg) < 0.05) {
      this.throwTiltDeg = 0;
      this.applyStageTransform();
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.setThrowTilt(0);
      return;
    }
    const token = this.tiltSettleToken;
    let last = performance.now();
    const step = () => {
      if (this.tiltSettleToken !== token) return;
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      const next = this.throwTiltDeg * Math.exp(-dt * 18);
      if (Math.abs(next) < 0.25) {
        this.throwTiltDeg = 0;
        this.tiltSettleRef = 0;
        this.applyStageTransform();
        return;
      }
      this.throwTiltDeg = next;
      this.applyStageTransform();
      this.tiltSettleRef = requestAnimationFrame(step);
    };
    this.tiltSettleRef = requestAnimationFrame(step);
  }

  private applyVideoTransform(): void {
    const mirror = this._facing === 'right' ? 'scaleX(-1) ' : '';
    for (const el of [this.videoA, this.videoB]) {
      if (!el.classList.contains('is-front')) continue;
      if (!el.style.transform.includes('scaleY')) el.style.transform = mirror.trim();
    }
  }

  // ── Pose / bounds reporting ────────────────────────────────────────────────

  private markPoseDirty(): void {
    if (this.poseTimer !== null) return;
    this.poseTimer = window.setTimeout(() => {
      this.poseTimer = null;
      this.reportPose();
    }, 400);
  }

  private reportPose(): void {
    if (!this.pos) return;
    const hull = this.geometry.hull;
    this.emit('pose', {
      x: (this.pos.x + this.halfW - hull.x) / hull.width,
      y: (this.pos.y + this.halfH - hull.y) / hull.height,
      facing: this._facing,
      sleeping: this.sleeping,
    });
  }

  /** All movement funnels through here: updates `pos` and moves the window. */
  sendBounds(px: number, py: number): void {
    this.pos = { x: Math.round(px), y: Math.round(py) };
    this.lastMoveSentAt = performance.now();
    this.updateBubblePlacement(this.pos.x, this.pos.y);
    this.emit('move-window', {
      x: Math.round(px - this.margin.l),
      y: Math.round(py - this.margin.t),
    });
    this.markPoseDirty();
  }

  private allowNegativeWinY(): boolean {
    if (this.config.window.allowNegativeWinY !== undefined) {
      return this.config.window.allowNegativeWinY;
    }
    return !this.logicalSpace && this.config.platform !== 'darwin';
  }

  private updateBubblePlacement(px: number, py: number): void {
    const areas = this.geometry.areas;
    const panels = this.geometry.panels.length === areas.length && areas.length > 0 ? this.geometry.panels : areas;
    const cx = px + this.halfW;
    const cy = py + this.halfH;
    const area = resolveRect(areas, cx, cy);
    const idx = area ? areas.indexOf(area) : -1;
    const panel = idx >= 0 ? (panels[idx] ?? area!) : this.geometry.hull;
    const areaBottom = area ? area.y + area.height : panel.y + panel.height;
    const winBottom = py - this.margin.t + this.winH;
    const minAboveRoom = Math.max(72, (this.config.font.size || 15) * 4.5 + 16);
    const needCompact = this.margin.t < minAboveRoom;
    const wouldClipTop = py + this.bottomPad - this.margin.t < panel.y;
    const wouldClipBottom = winBottom + 110 > areaBottom;
    const placeBelow = !wouldClipBottom && (wouldClipTop || needCompact);
    const placeCompactAbove = !placeBelow && needCompact;
    this.bubbleEl.classList.toggle('is-below', placeBelow);
    this.bubbleEl.classList.toggle('is-compact-above', placeCompactAbove);
  }

  /** Initial placement: corner anchor or custom position. */
  position(): void {
    const hull = this.geometry.hull;
    let x: number;
    let y: number;
    if (this.customPos) {
      x = this.customPos.rx * hull.width + hull.x - this.halfW;
      y = this.customPos.ry * hull.height + hull.y - this.halfH;
    } else {
      const home = this.config.home;
      x = home.x;
      y = home.y;
    }
    this.sendBounds(x, y);
  }

  /** Home = the configured anchor position (corner placement). */
  goHome(): void {
    this.stopThrow();
    this.stopMove();
    this.customPos = null;
    this.position();
  }

  currentCenterX(): number {
    if (this.pos) return this.pos.x + this.halfW;
    return 0;
  }

  currentCenterY(): number {
    if (this.pos) return this.pos.y + this.halfH;
    return 0;
  }

  /**
   * Resolve the real pet box top-left from the live native window origin (`window.screenX/Y`)
   * so dragging starts from where the window actually sits instead of a stale cached `this.pos`.
   */
  private actualBoxPos(): { x: number; y: number } | null {
    if (typeof window === 'undefined') return null;
    // Do not revert a programmatic move (e.g. `goHome` / instant `moveTo`) whose native
    // `SetWindowPos` is still in flight.
    if (performance.now() - this.lastMoveSentAt < 120) return null;
    const sx = Number(window.screenX);
    const sy = Number(window.screenY);
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
    if (this.logicalSpace) {
      return { x: Math.round(sx + this.margin.l), y: Math.round(sy + this.margin.t) };
    }
    const dpr = this.dpr();
    const expectedWinX = this.pos ? this.pos.x - this.margin.l : NaN;
    const expectedWinY = this.pos ? this.pos.y - this.margin.t : NaN;
    if (Number.isFinite(expectedWinX) && Number.isFinite(expectedWinY)) {
      if (Math.abs(sx - expectedWinX) <= 4 && Math.abs(sy - expectedWinY) <= 4) {
        return { x: Math.round(sx + this.margin.l), y: Math.round(sy + this.margin.t) };
      }
      if (dpr !== 1 && Math.abs(sx * dpr - expectedWinX) <= 4 && Math.abs(sy * dpr - expectedWinY) <= 4) {
        return { x: Math.round(sx * dpr + this.margin.l), y: Math.round(sy * dpr + this.margin.t) };
      }
    }
    const innerW = Number(window.innerWidth);
    const cfgWinW = this.config.window.width;
    if (!(innerW > 0) || !(cfgWinW > 0)) return null;
    let scale = 0;
    if (Math.abs(innerW - cfgWinW) <= 4) {
      scale = 1;
    } else if (dpr !== 1 && Math.abs(innerW * dpr - cfgWinW) <= 4) {
      scale = dpr;
    } else {
      return null;
    }
    return { x: Math.round(sx * scale + this.margin.l), y: Math.round(sy * scale + this.margin.t) };
  }

  // ── Throw space ────────────────────────────────────────────────────────────

  private throwSpaceOf(): ThrowSpace {
    if (!this.space) {
      this.space = throwSpace({
        areas: this.geometry.areas,
        panels: this.geometry.panels,
        size: this.size,
        sideAllow: this.sideAllow,
        topAllow: this.topAllow,
        marginT: this.margin.t,
        allowNegativeWinY: this.allowNegativeWinY(),
      });
    }
    return this.space;
  }

  /** Display geometry changed: rebuild the throw space and re-locate the pet. */
  setGeometry(geo: DisplayGeometry, home?: { x: number; y: number }): void {
    this.geometry = geo;
    if (home) (this.config as { home: { x: number; y: number } }).home = home;
    this.space = null;
    if (this.dragState.active || this.throwState) return;
    this.stopMove();
    if (!this.pos) {
      this.position();
      return;
    }
    // Preserve world position; clamp back onto the visible union if a screen
    // disappeared or the top/bottom inset changed from under the pet.
    const clamped = clampBoxToRegion({
      areas: geo.areas,
      panels: geo.panels,
      x: this.pos.x,
      y: this.pos.y,
      size: this.size,
      sideAllow: this.sideAllow,
      topAllow: this.topAllow,
      marginT: this.margin.t,
      allowNegativeWinY: this.allowNegativeWinY(),
      allowCross: false,
    });
    const boxChanged = clamped.x !== this.pos.x || clamped.y !== this.pos.y;
    if (boxChanged) {
      this.customPos = {
        rx: (clamped.x + this.halfW - geo.hull.x) / geo.hull.width,
        ry: (clamped.y + this.halfH - geo.hull.y) / geo.hull.height,
      };
    } else if (this.customPos) {
      this.customPos = {
        rx: (this.pos.x + this.halfW - geo.hull.x) / geo.hull.width,
        ry: (this.pos.y + this.halfH - geo.hull.y) / geo.hull.height,
      };
    }
    this.position();
  }

  // ── Playback engine ────────────────────────────────────────────────────────

  /** Resolve an animation pool name to its asset URL (e.g. `.mov` on macOS). */
  private resolveAnimationUrl(name: string): string {
    return buildAnimationUrl(this.config.assetBase, name, this.config.assetMap, this.config.defaultExt);
  }

  private clearLoadState(el: HTMLVideoElement): void {
    const abort = this.loadAborts.get(el);
    if (abort) {
      abort.abort();
      this.loadAborts.delete(el);
    }
    const cleanup = this.loadCleanups.get(el);
    if (cleanup) {
      cleanup();
      this.loadCleanups.delete(el);
    }
  }

  private setVideoSource(el: HTMLVideoElement, src: string, nextBlobUrl: string | null): void {
    el.src = src;
    const prevBlob = this.blobUrls.get(el);
    if (nextBlobUrl) {
      this.blobUrls.set(el, nextBlobUrl);
    } else {
      this.blobUrls.delete(el);
    }
    if (prevBlob && prevBlob !== nextBlobUrl) {
      URL.revokeObjectURL(prevBlob);
    }
  }

  /** Release active Blob URLs and in-flight fetches. */
  dispose(): void {
    this.tiltSettleToken++;
    if (this.tiltSettleRef) {
      cancelAnimationFrame(this.tiltSettleRef);
      this.tiltSettleRef = 0;
    }
    for (const el of [this.videoA, this.videoB]) {
      if (!el) continue;
      this.clearLoadState(el);
      const blob = this.blobUrls.get(el);
      if (blob) {
        URL.revokeObjectURL(blob);
        this.blobUrls.delete(el);
      }
    }
  }

  /**
   * Dual-buffer source switch with crossfade. `next` is a pool name (served
   * from the asset base) unless `url` is set. `once=false` loops forever.
   */
  switchTo(next: string, nextOnce: boolean, playbackId?: string | null, url?: string): void {
    if (!next) return;
    const pending = this.pending;
    if (pending && pending.anim === next && pending.url === url && pending.once === nextOnce) {
      // Same target already loading: keep the squash feedback alive.
      if (this.pendingSquash) {
        this.pendingSquash = false;
        this.startSquash(this.front === 0 ? this.videoA : this.videoB);
      }
      if (playbackId) {
        this.playback = playbackId;
        this.emit('playback', { playbackId, status: 'playing' });
      }
      return;
    }
    const gen = ++this.gen;
    this.pending = { anim: next, url, once: nextOnce, gen };
    const el = this.front === 0 ? this.videoB : this.videoA;
    this.lastSource = url ? 'url' : 'name';
    const targetUrl = url || this.resolveAnimationUrl(next);
    el.loop = !nextOnce;
    el.muted = true;
    el.autoplay = true;
    el.onended = nextOnce ? () => this.handleEnded() : null;

    this.clearLoadState(el);
    const loadGuard = (why: string, reason: string) => {
      if (!this.pending || this.pending.gen !== gen) return;
      this.pending = null;
      console.warn('[webview-pet] asset load failed anim=' + next + ': ' + why);
      if (playbackId) {
        if (this.playback === playbackId) this.playback = null;
        this.emit('playback', { playbackId, status: 'failed', reason });
      }
    };
    const loadTimer = window.setTimeout(() => loadGuard('10s timeout', 'asset-load'), ASSET_LOAD_TIMEOUT_MS);

    const commitSource = (src: string, nextBlobUrl: string | null) => {
      if (!this.pending || this.pending.gen !== gen) {
        if (nextBlobUrl) URL.revokeObjectURL(nextBlobUrl);
        return;
      }
      const onReady = () => {
        el.removeEventListener('loadeddata', onReady);
        window.clearTimeout(loadTimer);
        el.onerror = null;
        this.loadCleanups.delete(el);
        if (!this.pending || this.pending.gen !== gen) return;
        const old = this.front === 0 ? this.videoA : this.videoB;
        el.classList.add('is-front');
        if (old && old !== el) {
          old.classList.remove('is-front');
          old.onended = null;
          old.pause();
          if (this.playback && this.playback !== playbackId) {
            this.emit('playback', { playbackId: this.playback, status: 'cancelled', reason: 'superseded' });
          }
        }
        this.front = this.front === 0 ? 1 : 0;
        this.pending = null;
        this.playback = playbackId || null;
        el.style.transform = this._facing === 'right' ? 'scaleX(-1)' : '';
        if (this.frozen) {
          el.pause();
          if (playbackId) this.emit('playback', { playbackId, status: 'playing' });
        } else {
          el.play()
            .then(() => {
              if (playbackId) this.emit('playback', { playbackId, status: 'playing' });
            })
            .catch(() => {
              if (!playbackId) return;
              if (this.playback === playbackId) this.playback = null;
              this.emit('playback', { playbackId, status: 'failed', reason: 'play-rejected' });
            });
        }
        if (this.pendingSquash) {
          this.pendingSquash = false;
          this.startSquash(el);
        }
        if (this.pendingMove) this.startMoveDrive(el);
      };
      const onError = () => {
        window.clearTimeout(loadTimer);
        this.loadCleanups.delete(el);
        loadGuard('video error', 'decode-error');
      };
      this.loadCleanups.set(el, () => {
        el.removeEventListener('loadeddata', onReady);
        el.onerror = null;
        window.clearTimeout(loadTimer);
      });
      el.onerror = onError;
      el.addEventListener('loadeddata', onReady);
      this.setVideoSource(el, src, nextBlobUrl);
      el.load();
      if (!nextBlobUrl && el.readyState >= 2 && Boolean(el.currentSrc) && el.currentSrc === el.src) {
        onReady();
      }
    };

    // macOS WKWebView stalls when AVFoundation loads `.mov`/`.mp4` directly over
    // custom `pet://` protocol; fetch once and play via Blob URL so alpha and
    // load speed work reliably.
    if (shouldLoadVideoViaBlob(targetUrl, window.location.href, this.isMacWebKit)) {
      const controller = new AbortController();
      this.loadAborts.set(el, controller);
      fetch(targetUrl, { signal: controller.signal })
        .then(async (resp) => {
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          const raw = await resp.blob();
          if (!this.pending || this.pending.gen !== gen) return;
          const headerType = resp.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
          const ext = getVideoExtension(targetUrl);
          const mime =
            headerType && headerType.startsWith('video/')
              ? headerType
              : ext
                ? mimeTypeForVideoExt(ext)
                : 'video/quicktime';
          const objectUrl = URL.createObjectURL(new Blob([raw], { type: mime }));
          this.loadAborts.delete(el);
          commitSource(objectUrl, objectUrl);
        })
        .catch((err) => {
          this.loadAborts.delete(el);
          if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') return;
          window.clearTimeout(loadTimer);
          loadGuard('fetch error: ' + String((err as { message?: string })?.message ?? err), 'decode-error');
        });
      return;
    }

    commitSource(targetUrl, null);
  }

  playOnce(name: string, playbackId?: string | null, url?: string): void {
    this.anim = name;
    this.once = true;
    this.switchTo(name, true, playbackId, url);
  }

  playUrlOnce(url: string, playbackId?: string | null): void {
    this.stopMove();
    this.anim = url;
    this.once = true;
    this.switchTo(url, true, playbackId, url);
  }

  // ── Random chain ───────────────────────────────────────────────────────────

  /** The single entry of the random chain, reached when a playback ends. */
  playIdle(): void {
    if (this.frozen) return;
    if (this.sleeping) return;
    this.stopMove();
    const { animations, animationWeights } = this.config;
    const roll = Math.random();
    const k = rollKind(roll, animationWeights, { fixed: this.config.fixed });
    let next: string;
    if (k === 'idle') {
      next = pick(animations.idle, this.anim);
    } else if (k === 'turn') {
      next = pick(animations.turn ?? [], this.anim);
    } else if (k === 'move' && !this.menuOpen && !this.dragState.active && !this.throwState) {
      const moved = this.tryMove();
      if (moved === false) {
        next = pickCategoryAction(animations.categories ?? [], animations.idle, this._facing, this.anim).name;
      } else if (typeof moved === 'string') {
        next = moved;
      } else {
        this.playOnce(this.anim);
        return;
      }
    } else {
      next = pickCategoryAction(animations.categories ?? [], animations.idle, this._facing, this.anim).name;
    }
    this.playOnce(next);
  }

  /** Chain advancement after a one-shot playback ends. */
  handleEnded(): void {
    if (this.playback) {
      const done = this.playback;
      this.playback = null;
      this.emit('playback', { playbackId: done, status: 'ended' });
    }
    this.emit('ended', { name: this.anim, source: this.lastSource });
    // Sleep state machine owns the chain while asleep.
    if (this.sleeping) {
      const set = this.sleepSet;
      if (set && this.sleepPhase === 'start') {
        this.sleepPhase = 'loop';
        this.anim = set.loop;
        this.once = false;
        this.switchTo(set.loop, false);
        return;
      }
      if (set && this.sleepPhase === 'end') {
        this.sleeping = false;
        this.sleepSet = null;
        this.sleepPhase = null;
        this.emit('sleep-ended', {});
        this.playIdle();
        return;
      }
      if (set && this.anim !== set.loop) {
        this.anim = set.loop;
        this.once = false;
        this.switchTo(set.loop, false);
      }
      return;
    }
    if (this.dragState.active) return;
    if (this.frozen) return;
    const { animations } = this.config;
    if (this.menuOpen) {
      if (animations.idle.length) this.playOnce(pick(animations.idle, this.anim));
      return;
    }
    if (isEventAnim(animations.events, this.anim)) {
      // Status animations rotate within their slot while the status persists.
      const pool = animations.events?.status ?? [];
      const next = this.statusLevel !== null && !this.statusTerminal ? nextStatusAnim(pool, this.anim) : null;
      if (next !== null) {
        this.playOnce(next);
        return;
      }
      if (this.resumeStatusAnim()) return;
      if (animations.idle.length) this.playOnce(pick(animations.idle, this.anim));
      return;
    }
    if ((animations.turn ?? []).includes(this.anim)) {
      this.facing = this._facing === 'left' ? 'right' : 'left';
    }
    if ((animations.drag ?? []).includes(this.anim) || (animations.clicks ?? []).includes(this.anim)) {
      if (this.resumeStatusAnim()) return;
      if (animations.idle.length) this.playOnce(pick(animations.idle, this.anim));
      return;
    }
    this.playIdle();
  }

  /** Resume the status-slot loop after an interaction animation ends. */
  resumeStatusAnim(): boolean {
    if (this.frozen || this.sleeping) return false;
    const level = this.statusLevel;
    if (level === null || this.statusTerminal) return false;
    const pool = this.config.animations.events?.status;
    if (!pool || pool.length === 0) return false;
    const slot = pool[level];
    if (slot === undefined) return false;
    const name = pickSlot(slot, this.anim);
    const rotating = Array.isArray(slot) && slot.length > 1;
    if (rotating) this.playOnce(name);
    else this.switchTo(name, false);
    return true;
  }

  // ── Sleep ──────────────────────────────────────────────────────────────────

  /** Sleep state command: `{sleeping:true, start, loop, end}` or `{sleeping:false}`. */
  setSleep(state: SleepPayload | { sleeping: false }): void {
    if (!state.sleeping) {
      if (!this.sleeping || this.sleepPhase === 'end') return;
      if (this.sleepPhase === 'start') {
        // Interrupted while falling asleep: cancel without playing the wake-up.
        this.sleeping = false;
        this.sleepSet = null;
        this.sleepPhase = null;
        this.emit('sleep-ended', {});
        return;
      }
      this.sleepPhase = 'end';
      this.stopMove();
      this.playOnce(this.sleepSet!.end);
      return;
    }
    if (this.sleeping) return;
    const set = state;
    this.sleeping = true;
    this.sleepSet = set;
    this.sleepPhase = 'start';
    this.stopMove();
    this.setStatusInternal(null, false, null);
    this.playOnce(set.start);
    this.sayRandom(this.config.sleepTexts.start, SLEEP_REFUSE_MS);
    this.emit('sleep-started', {});
  }

  /** Click while asleep: request a wake-up (host mirrors the state). */
  requestWake(): void {
    this.emit('sleep-request', { action: 'wake' });
  }

  requestSleep(): void {
    this.emit('sleep-request', { action: 'sleep' });
  }

  /** Refuse text shown when a request is rejected because the pet is asleep. */
  refuseWhileSleeping(): void {
    this.sayRandom(this.config.sleepTexts.refuse, SLEEP_REFUSE_MS);
  }

  private sayRandom(pool: string[] | undefined, duration: number): void {
    if (!pool || pool.length === 0) return;
    this.showSay(pick(pool), undefined, duration, false);
  }

  // ── Freeze (lock) ──────────────────────────────────────────────────────────

  applyFreeze(next: boolean): void {
    if (this.frozen === next) return;
    this.frozen = next;
    const el = this.front === 0 ? this.videoA : this.videoB;
    if (next) {
      this.stopMove();
      if (el) el.pause();
      const interrupted = this.playback;
      if (interrupted) {
        this.playback = null;
        this.emit('playback', { playbackId: interrupted, status: 'cancelled', reason: 'frozen' });
      }
      this.setStatusInternal(this.statusLevel, this.statusTerminal, null);
      return;
    }
    // Unfreeze: resume the sleep pose, then the status loop, else one idle.
    if (this.sleeping) {
      if (el) el.play().catch(() => {});
      return;
    }
    if (this.resumeStatusAnim()) return;
    if (this.config.animations.idle.length) this.playOnce(pick(this.config.animations.idle, this.anim));
  }

  // ── Status linkage ─────────────────────────────────────────────────────────

  setStatus(level: number, text: string | null, terminal: boolean): void {
    this.setStatusInternal(level, terminal, text);
  }

  private setStatusInternal(level: number | null, terminal: boolean, text: string | null): void {
    this.statusLevel = level;
    this.statusTerminal = terminal;
    this.statusText = text;
    if (level !== null) {
      // Pick and play the status animation unless frozen or asleep.
      if (!this.frozen && !this.sleeping) {
        const pool = this.config.animations.events?.status;
        const slot = pool?.[level];
        if (slot !== undefined) {
          const name = pickSlot(slot, this.anim);
          if (Array.isArray(slot) && slot.length > 1) this.playOnce(name);
          else this.switchTo(name, false);
        }
      }
    }
    this.renderBubble();
  }

  clearStatus(): void {
    this.setStatusInternal(null, false, null);
    if (!this.frozen && !this.sleeping && !this.dragState.active) {
      if (this.config.animations.idle.length) this.playOnce(pick(this.config.animations.idle, this.anim));
    }
  }

  // ── Bubble ─────────────────────────────────────────────────────────────────

  /**
   * Show a speech bubble. `anim` links an `events.whisper` animation.
   */
  showSay(text: string, image?: string, duration?: number, anim = false, facing?: Facing): void {
    const d = duration ?? this.config.bubble.durationMs ?? BUBBLE_DURATION_MS;
    this.sayState = {
      text,
      image,
      expiresAt: d > 0 ? Date.now() + d : null,
    };
    if (anim && !this.frozen && !this.sleeping && !this.dragState.active) {
      const pool = this.config.animations.events?.whisper;
      if (pool && pool.length) {
        const name = pickSlot(pool[0]!, this.anim);
        this.playOnce(name);
      }
    }
    if (facing) this.facing = facing;
    if (this.pos) this.updateBubblePlacement(this.pos.x, this.pos.y);
    this.renderBubble();
    this.scheduleBubbleExpire();
  }

  clearSay(): void {
    this.sayState = null;
    this.renderBubble();
    if (this.bubbleTimer !== null) {
      window.clearTimeout(this.bubbleTimer);
      this.bubbleTimer = null;
    }
  }

  private scheduleBubbleExpire(): void {
    if (this.bubbleTimer !== null) window.clearTimeout(this.bubbleTimer);
    this.bubbleTimer = null;
    const expiries = [this.sayState?.expiresAt, this.statusTerminal ? (this.statusExpires ?? null) : null].filter(
      (v): v is number => typeof v === 'number',
    );
    if (expiries.length === 0) return;
    const next = Math.min(...expiries);
    this.bubbleTimer = window.setTimeout(() => {
      this.bubbleTimer = null;
      const now = Date.now();
      if (this.sayState && this.sayState.expiresAt !== null && this.sayState.expiresAt <= now) this.sayState = null;
      if (this.statusTerminal && this.statusExpires !== null && this.statusExpires <= now) {
        this.setStatusInternal(null, false, null);
      }
      this.renderBubble();
      this.scheduleBubbleExpire();
    }, Math.max(0, next - Date.now()) + 20);
  }

  private statusExpires: number | null = null;

  /**
   * Single-slot bubble rendering. Priority: terminal status (does not yield)
   * > say > persistent status (yields freely).
   */
  renderBubble(): void {
    if (this.statusTerminal && this.statusText) {
      if (this.statusExpires === null) this.statusExpires = Date.now() + TERMINAL_BUBBLE_DURATION_MS;
    } else {
      this.statusExpires = null;
    }
    let show: SayState | null = null;
    if (this.statusTerminal && this.statusText) {
      show = { text: this.statusText, expiresAt: this.statusExpires };
    } else if (this.sayState) {
      show = this.sayState;
    } else if (this.statusText) {
      show = { text: this.statusText, expiresAt: null };
    }
    if (!show) {
      this.bubbleEl.classList.remove('is-on');
      this.bubbleEl.innerHTML = '';
      return;
    }
    const key = show.text + '|' + (show.image ?? '');
    if (this.bubbleEl.dataset.key === key && this.bubbleEl.classList.contains('is-on')) return;
    this.bubbleEl.dataset.key = key;
    this.bubbleEl.innerHTML = '';
    const text = document.createElement('div');
    text.textContent = show.text;
    this.bubbleEl.appendChild(text);
    if (show.image) {
      const img = document.createElement('img');
      img.className = 'bubble-img';
      img.src = show.image;
      img.addEventListener('error', () => img.remove());
      this.bubbleEl.appendChild(img);
    }
    this.bubbleEl.classList.add('is-on');
    this.scheduleBubbleExpire();
  }

  // ── Squash ─────────────────────────────────────────────────────────────────

  startSquash(el: HTMLVideoElement, depth = SQ_SQUASH): void {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const token = ++this.squashToken;
    if (this.squashRef) cancelAnimationFrame(this.squashRef);
    el.style.transformOrigin = 'bottom';
    const t0 = performance.now();
    const step = () => {
      if (this.squashToken !== token) return;
      const u = Math.min((performance.now() - t0) / SQ_DURATION_MS, 1);
      const scale = squashScale(u, depth);
      el.style.transform = (this._facing === 'right' ? 'scaleX(-1) ' : '') + 'scaleY(' + scale + ')';
      if (u < 1) {
        this.squashRef = requestAnimationFrame(step);
      } else {
        this.squashRef = 0;
        el.style.transformOrigin = '';
        el.style.transform = this._facing === 'right' ? 'scaleX(-1)' : '';
      }
    };
    this.squashRef = requestAnimationFrame(step);
  }

  private stopSquash(): void {
    this.squashToken++;
    if (this.squashRef) {
      cancelAnimationFrame(this.squashRef);
      this.squashRef = 0;
    }
  }

  // ── Motion: wander ─────────────────────────────────────────────────────────

  /** Plan and start a wander move. Returns false when no route is possible. */
  tryMove(preferredName?: string, playbackId?: string | null): boolean | string {
    if (this.moveRef || this.pendingMove || this.throwState) return true;
    const moves = this.config.animations.moves;
    if (!moves || !moves.actions.length) return false;
    const chosen = preferredName
      ? moves.actions.find((a) => a.name === preferredName) || null
      : moves.actions[Math.floor(Math.random() * moves.actions.length)];
    if (!chosen) return false;
    const mp = { ...moves.default, ...(chosen.params ?? {}) };
    const dir: 1 | -1 = this._facing === 'right' ? 1 : -1;
    const hull = this.geometry.hull;
    const distScale = this.size / 462;
    const invMotion = this.motionScale > 1 ? 1 / this.motionScale : 1;
    const cx = this.currentCenterX();
    const cy = this.currentCenterY();
    const wanderArea = this.config.physics.confineToScreen ? resolveRect(this.geometry.areas, cx, cy) : null;
    const plan = planMove({
      cx: cx - hull.x,
      cy: cy - hull.y,
      W: hull.width,
      H: hull.height,
      dir,
      minDist: mp.minDist * distScale * invMotion,
      maxDist: mp.maxDist * distScale * invMotion,
      margin: mp.margin * invMotion,
      halfW: this.halfW,
      sideAllow: this.sideAllow,
      areas: wanderArea ? [{ x: wanderArea.x - hull.x, y: wanderArea.y - hull.y, width: wanderArea.width, height: wanderArea.height }] : undefined,
    });
    if (!plan) return false;
    this.pendingMove = { plan, dir, leadSec: mp.leadSec, tailSec: mp.tailSec };
    this.anim = chosen.name;
    this.once = true;
    this.switchTo(chosen.name, true, playbackId);
    return chosen.name;
  }

  /** Drive window movement during a wander animation (lead/tail hold still). */
  private startMoveDrive(el: HTMLVideoElement): void {
    const pm = this.pendingMove;
    if (!pm || this.moveRef) return;
    this.pendingMove = null;
    const { plan, leadSec, tailSec } = pm;
    const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 10.09;
    const travelWindow = Math.max(0.1, duration - leadSec - tailSec);
    const token = ++this.moveToken;
    const hull = this.geometry.hull;
    const step = () => {
      if (this.moveToken !== token) return;
      const t = el.currentTime || 0;
      let ratioX: number;
      if (t <= leadSec) ratioX = plan.startRatio;
      else if (t >= duration - tailSec) ratioX = plan.targetRatio;
      else ratioX = plan.startRatio + (plan.targetRatio - plan.startRatio) * ((t - leadSec) / travelWindow);
      const targetX = ratioX * hull.width + hull.x - this.halfW;
      const targetY = plan.startYRatio * hull.height + hull.y - this.halfH;
      this.sendBounds(targetX, targetY);
      if (t < duration - tailSec) {
        this.moveRef = requestAnimationFrame(step);
      } else {
        this.moveRef = 0;
        this.customPos = { rx: (targetX + this.halfW - hull.x) / hull.width, ry: (targetY + this.halfH - hull.y) / hull.height };
        this.emit('move-ended', { x: this.customPos.rx, y: this.customPos.ry });
      }
    };
    this.moveRef = requestAnimationFrame(step);
  }

  stopMove(): void {
    this.pendingMove = null;
    this.moveToken++;
    if (this.moveRef) {
      cancelAnimationFrame(this.moveRef);
      this.moveRef = 0;
    }
    this.stopPosFollow();
  }

  // ── Motion: drag follow ────────────────────────────────────────────────────

  private stopDragFollow(): void {
    this.dragFollowToken++;
    if (this.dragFollowRef) {
      cancelAnimationFrame(this.dragFollowRef);
      this.dragFollowRef = 0;
    }
    this.dragTarget = null;
    this.dragVel = { vx: 0, vy: 0 };
  }

  private startDragFollow(): void {
    if (this.dragFollowRef) return;
    const token = ++this.dragFollowToken;
    let last = performance.now();
    const step = () => {
      if (this.dragFollowToken !== token) return;
      const target = this.dragTarget;
      if (!target || !this.pos) {
        this.dragFollowRef = 0;
        return;
      }
      const clampedTarget = clampBoxToRegion({
        areas: this.geometry.areas,
        panels: this.geometry.panels,
        x: target.x,
        y: target.y,
        size: this.size,
        sideAllow: this.sideAllow,
        topAllow: this.topAllow,
        marginT: this.margin.t,
        allowNegativeWinY: this.allowNegativeWinY(),
        allowCross: true,
        pointer: this.lastPointer ?? undefined,
      });
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, MAX_STEP_DT * 2);
      last = now;
      const vel = this.dragVel;
      let x = this.pos.x;
      let y = this.pos.y;
      if (
        Math.abs(clampedTarget.x - x) <= 1.5 &&
        Math.abs(clampedTarget.y - y) <= 1.5 &&
        Math.abs(vel.vx) < 15 &&
        Math.abs(vel.vy) < 15
      ) {
        x = clampedTarget.x;
        y = clampedTarget.y;
        vel.vx = 0;
        vel.vy = 0;
      } else {
        const nextX = dragSpringStep(x, vel.vx, clampedTarget.x, dt);
        const nextY = dragSpringStep(y, vel.vy, clampedTarget.y, dt);
        x = nextX.x;
        vel.vx = nextX.v;
        y = nextY.x;
        vel.vy = nextY.v;
      }
      const rx = Math.round(x);
      const ry = Math.round(y);
      if (rx !== this.pos.x || ry !== this.pos.y) {
        this.sendBounds(rx, ry);
      }
      this.dragFollowRef = requestAnimationFrame(step);
    };
    this.dragFollowRef = requestAnimationFrame(step);
  }

  // ── Motion: throw ──────────────────────────────────────────────────────────

  stopThrow(): void {
    this.throwToken++;
    if (this.throwRef) {
      cancelAnimationFrame(this.throwRef);
      this.throwRef = 0;
    }
    this.throwState = null;
    this.tiltSettleToken++;
    if (this.tiltSettleRef) {
      cancelAnimationFrame(this.tiltSettleRef);
      this.tiltSettleRef = 0;
    }
    if (this.throwTiltDeg !== 0) {
      this.throwTiltDeg = 0;
      this.applyStageTransform();
    }
  }

  /** Gravity integration with edge bouncing, landing squash and flight reports. */
  startThrow(px: number, py: number, vx: number, vy: number, acrossScreens?: boolean): void {
    this.stopDragFollow();
    this.stopMove();
    this.tiltSettleToken++;
    if (this.tiltSettleRef) {
      cancelAnimationFrame(this.tiltSettleRef);
      this.tiltSettleRef = 0;
    }
    const physics = this.config.physics;
    const allowAcross = acrossScreens ?? this.throwAcrossScreens;
    const lockScreen = !allowAcross ? screenOfBox(this.throwSpaceOf(), px, py) : -1;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const initPose = throwVisualPose(vx, vy, this._facing);
    this.facing = initPose.facing;
    this.setThrowTilt(reducedMotion ? 0 : initPose.tiltDeg);

    const token = ++this.throwToken;
    let state: ThrowState = { x: px, y: py, vx, vy };
    let last = performance.now();
    let prevGrounded = false;
    this.emit('throw-start', { x: px, y: py, vx, vy });
    const step = () => {
      if (this.throwToken !== token) return;
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const fallingVy = state.vy;
      const sp = this.throwSpaceOf();
      const res = throwFrame(state, dt, sp, physics, lockScreen);
      state = { x: res.x, y: res.y, vx: res.vx, vy: res.vy };
      this.throwState = state;
      if (now - this.lastFlightReport > FLIGHT_REPORT_MS) {
        this.lastFlightReport = now;
        this.emit('flight', {
          x: state.x + this.halfW,
          y: state.y + this.halfH,
          vx: state.vx,
          vy: state.vy,
          size: this.size,
        });
      }
      // Local multi-pet collision against host-broadcast peer states.
      if (physics.petCollision) {
        const myBody = bodyPixelBox({
          x: state.x,
          y: state.y,
          size: this.size,
          bottomPad: this.bottomPad,
          hitBox: this.config.hitBox,
        });
        for (const [id, o] of Object.entries(this.others)) {
          if (!o) continue;
          const otherBody = bodyPixelBox({
            x: o.x,
            y: o.y,
            size: o.size,
            bottomPad: o.bottomPad ?? 0,
            hitBox: this.config.hitBox,
          });
          if (!rectsOverlap(myBody, otherBody)) continue;
          const hit = collidePet(
            { x: state.x, y: state.y, vx: state.vx, vy: state.vy, size: this.size },
            { x: o.x, y: o.y, vx: o.vx, vy: o.vy, size: o.size },
          );
          if (hit) {
            state.vx = hit.fvx;
            state.vy = hit.fvy;
            this.throwState = state;
            this.emit('collide', { targetId: id, vx: hit.hvx, vy: hit.hvy });
            break;
          }
        }
      }
      const pose = throwVisualPose(state.vx, state.vy, this._facing);
      if (pose.facing !== this._facing) {
        this.facing = pose.facing;
      }
      if (!reducedMotion) {
        const targetTilt = pose.tiltDeg;
        const snap = res.bounced ? 0.55 : 1 - Math.exp(-dt * 24);
        const nextTilt = this.throwTiltDeg + (targetTilt - this.throwTiltDeg) * snap;
        this.setThrowTilt(Math.abs(targetTilt - nextTilt) < 0.15 ? targetTilt : nextTilt);
      }
      this.sendBounds(res.x, res.y);
      // Landing squash on the air → ground transition.
      const curBounds = sp.bounds[res.screen] ?? sp.bounds[0];
      const grounded = curBounds ? res.y >= curBounds.maxY - 1 : false;
      if (res.bounced && grounded && !prevGrounded) {
        const frontEl = this.front === 0 ? this.videoA : this.videoB;
        this.startSquash(frontEl, landingSquash(fallingVy, SQ_SOFT_SPEED, SQ_HARD_SPEED, SQ_MAX_SQUASH));
      }
      prevGrounded = grounded;
      if (res.atRest) {
        this.throwRef = 0;
        this.throwState = null;
        this.settleTiltToZero();
        const hull = this.geometry.hull;
        this.customPos = {
          rx: (this.pos!.x + this.halfW - hull.x) / hull.width,
          ry: (this.pos!.y + this.halfH - hull.y) / hull.height,
        };
        this.emit('throw-end', { x: this.customPos.rx, y: this.customPos.ry, reason: 'rest' });
        return;
      }
      this.throwRef = requestAnimationFrame(step);
    };
    this.throwRef = requestAnimationFrame(step);
  }

  /** Peer states broadcast by the host for collision detection. */
  others: Record<string, { x: number; y: number; vx: number; vy: number; size: number; bottomPad?: number } | null> = {};

  /** External throw command: angle (deg, CCW from east) + power multiplier. */
  throwWith(angleDeg: number, power: number, acrossScreens?: boolean): void {
    if (this.dragState.active) return;
    const v = throwVelocity(angleDeg, power);
    if (this.pos) this.startThrow(this.pos.x, this.pos.y, v.vx, v.vy, acrossScreens);
  }

  /** Collision bounce from another pet. */
  onDeskHit(vx: number, vy: number): void {
    this.stopMove();
    this.stopDragFollow();
    this.stopThrow();
    if (this.pos) this.startThrow(this.pos.x, this.pos.y, vx, vy, this.throwAcrossScreens);
  }

  // ── Motion: position command ───────────────────────────────────────────────

  private stopPosFollow(): void {
    this.posFollowToken++;
    if (this.posFollowRef) {
      cancelAnimationFrame(this.posFollowRef);
      this.posFollowRef = 0;
    }
  }

  /**
   * Move the pet center to normalized hull coordinates.
   * `instant` teleports, `spring` chases with the drag spring, `line` tweens.
   */
  moveToCenter(rx: number, ry: number, mode: 'instant' | 'spring' | 'line', duration = 0): void {
    if (this.dragState.active) return;
    this.stopThrow();
    this.stopMove();
    const hull = this.geometry.hull;
    const targetCenter = clampPointToRegion(this.geometry.areas, rx * hull.width + hull.x, ry * hull.height + hull.y);
    const areas = this.geometry.areas;
    const panels = this.geometry.panels.length === areas.length && areas.length > 0 ? this.geometry.panels : areas;
    const area = resolveRect(areas, targetCenter.x, targetCenter.y);
    const areaIdx = area ? areas.indexOf(area) : -1;
    const targetArea = area ? [area] : areas;
    const targetPanel = area ? [panels[areaIdx] ?? area] : panels;
    const clamped = clampBoxToRegion({
      areas: targetArea,
      panels: targetPanel,
      x: targetCenter.x - this.halfW,
      y: targetCenter.y - this.halfH,
      size: this.size,
      sideAllow: this.sideAllow,
      topAllow: this.topAllow,
      marginT: this.margin.t,
      allowNegativeWinY: this.allowNegativeWinY(),
      allowCross: false,
    });
    const px = clamped.x;
    const py = clamped.y;
    const fx = (px + this.halfW - hull.x) / hull.width;
    const fy = (py + this.halfH - hull.y) / hull.height;
    if (mode === 'instant' || (mode === 'line' && duration <= 0)) {
      this.sendBounds(px, py);
      this.customPos = { rx: fx, ry: fy };
      this.emit('move-ended', { x: fx, y: fy });
      return;
    }
    const token = ++this.posFollowToken;
    if (mode === 'line') {
      const fromX = this.pos?.x ?? px;
      const fromY = this.pos?.y ?? py;
      const t0 = performance.now();
      const step = () => {
        if (this.posFollowToken !== token) return;
        const p = Math.min((performance.now() - t0) / Math.max(duration, 1), 1);
        if (p >= 1) {
          this.posFollowRef = 0;
          this.sendBounds(px, py);
          this.customPos = { rx: fx, ry: fy };
          this.emit('move-ended', { x: fx, y: fy });
          return;
        }
        this.sendBounds(fromX + (px - fromX) * p, fromY + (py - fromY) * p);
        this.posFollowRef = requestAnimationFrame(step);
      };
      this.posFollowRef = requestAnimationFrame(step);
      return;
    }
    let last = performance.now();
    const vel = { vx: 0, vy: 0 };
    const step = () => {
      if (this.posFollowToken !== token) return;
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, MAX_STEP_DT * 2);
      last = now;
      let x = this.pos!.x;
      let y = this.pos!.y;
      const springPower = this.config.physics.throwPower > 0 ? this.config.physics.throwPower : 1;
      vel.vx = springStep(vel.vx, x, px, dt, springPower);
      vel.vy = springStep(vel.vy, y, py, dt, springPower);
      x += vel.vx * dt;
      y += vel.vy * dt;
      this.sendBounds(x, y);
      if (Math.abs(px - x) < 0.5 && Math.abs(py - y) < 0.5 && Math.abs(vel.vx) < 1 && Math.abs(vel.vy) < 1) {
        this.posFollowRef = 0;
        this.sendBounds(px, py);
        this.customPos = { rx: fx, ry: fy };
        this.emit('move-ended', { x: fx, y: fy });
        return;
      }
      this.posFollowRef = requestAnimationFrame(step);
    };
    this.posFollowRef = requestAnimationFrame(step);
  }

  /** External absolute-position command (physical px, box top-left). */
  setBoxPos(x: number, y: number): void {
    this.stopThrow();
    this.stopMove();
    this.sendBounds(x, y);
    const hull = this.geometry.hull;
    this.customPos = {
      rx: (x + this.halfW - hull.x) / hull.width,
      ry: (y + this.halfH - hull.y) / hull.height,
    };
  }

  // ── Input ──────────────────────────────────────────────────────────────────

  private dpr(): number {
    return window.devicePixelRatio || 1;
  }

  /**
   * Multiplier converting DOM/pointer CSS coordinates into host window/screen
   * coordinates. On macOS in `logicalSpace`, WKWebView CSS pixels, `e.screenX/Y`,
   * and `e.clientX/Y` are already in AppKit logical points (1:1 across mixed-DPI
   * displays), so this returns 1 to avoid scale jumps when crossing monitors.
   */
  private coordScale(): number {
    return this.logicalSpace ? 1 : this.dpr();
  }

  /**
   * Resolve reliable screen coordinates for a pointer event. On Windows WebView2 while
   * the pet window is moving during drag, `e.screenX/Y` can momentarily jitter relative
   * to `window.screenX/Y + e.clientX/Y`; when both agree within 20px, prefer the
   * internally consistent `window.screen + client` value.
   */
  private reliableScreenCoord(e: PointerEvent): { x: number; y: number } | null {
    const sx = Number(e.screenX);
    const sy = Number(e.screenY);
    const validScreen = Number.isFinite(sx) && Number.isFinite(sy) && !(sx === 0 && sy === 0);
    if (typeof window !== 'undefined' && !this.logicalSpace) {
      const wx = Number(window.screenX);
      const wy = Number(window.screenY);
      const cx = Number(e.clientX);
      const cy = Number(e.clientY);
      if (Number.isFinite(wx) && Number.isFinite(wy) && Number.isFinite(cx) && Number.isFinite(cy)) {
        const derivedX = wx + cx;
        const derivedY = wy + cy;
        if (!validScreen) return { x: derivedX, y: derivedY };
        if (Math.hypot(derivedX - sx, derivedY - sy) <= 20) {
          return { x: derivedX, y: derivedY };
        }
      }
    }
    return validScreen ? { x: sx, y: sy } : null;
  }

  onPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    // Grabbing a frozen pet = user takeover; the host releases the lock.
    if (this.frozen) {
      this.applyFreeze(false);
      this.emit('lock-takeover', {});
    }
    this.stopThrow();
    this.stopDragFollow();
    this.stopMove();
    this.dragTrail = [];
    const pressNow = performance.now();
    const hadMenuOpen = this.menuOpen;
    const sling =
      this.throwSensitivity > 0 &&
      this.config.physics.throwPower > 0 &&
      !this.sleeping &&
      !hadMenuOpen &&
      pressNow - this.lastPressAt < SLINGSHOT_DOUBLE_MS;
    this.lastPressAt = -Infinity;
    this.hitEl.classList.add('dragging');
    try {
      this.hitEl.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    // Reconcile starting box position with the actual live native window position
    // so a stale cached `this.pos` never causes a jump when grabbing the pet.
    const startPos = this.actualBoxPos() ?? this.pos ?? { x: 0, y: 0 };
    if (!this.pos || this.pos.x !== startPos.x || this.pos.y !== startPos.y) {
      this.pos = { x: startPos.x, y: startPos.y };
      this.updateBubblePlacement(startPos.x, startPos.y);
    }
    const pressCoord = this.reliableScreenCoord(e) ?? { x: e.screenX, y: e.screenY };
    this.dragState = {
      active: true,
      dragging: false,
      hadMenuOpen,
      sx: pressCoord.x,
      sy: pressCoord.y,
      petX: startPos.x,
      petY: startPos.y,
      pressT: pressNow,
      moveT: pressNow,
      moveX: pressCoord.x,
      moveY: pressCoord.y,
      sling,
      anchorX: startPos.x + this.halfW,
      anchorY: startPos.y + this.halfH,
    };
    // Set drag active BEFORE closing any open menu so `set-busy` stays true without flickering false.
    if (hadMenuOpen) this.closeMenu();
    this.syncInputBusy();
  }

  onPointerMove(e: PointerEvent): void {
    const d = this.dragState;
    if (!d.active) return;
    if (e.buttons === 0) {
      // Buttons released without a pointerup: finish the drag here.
      this.onPointerUp(e);
      return;
    }
    const k = this.coordScale();
    const moveCoord = this.reliableScreenCoord(e) ?? { x: e.screenX, y: e.screenY };
    const dx = (moveCoord.x - d.sx) * k;
    const dy = (moveCoord.y - d.sy) * k;
    const now = performance.now();
    if (!d.dragging) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      d.dragging = true;
      this.pendingWindowPos = null;
      if (now - d.pressT > 0 && now - d.pressT <= RELEASE_WINDOW_MS) {
        this.dragTrail.push({ t: d.pressT, x: d.sx, y: d.sy });
        d.moveT = d.pressT;
        d.moveX = d.sx;
        d.moveY = d.sy;
      } else {
        d.moveT = now;
        d.moveX = moveCoord.x;
        d.moveY = moveCoord.y;
      }
      this.stage.classList.add('is-held');
      this.applyStageTransform();
      if (Math.abs(dx) > Math.abs(dy) * 0.5) {
        this.facing = dx > 0 ? 'right' : 'left';
      }
      if ((this.config.animations.drag ?? []).length && !this.sleeping) {
        this.playOnce(pick(this.config.animations.drag!));
      }
      this.emit('drag-start', { x: this.pos?.x ?? 0, y: this.pos?.y ?? 0 });
      this.syncInputBusy();
    }
    this.lastPointer = { x: moveCoord.x * k, y: moveCoord.y * k };
    // Record pointer trail in logical/CSS screen px (not multiplied by dpr) so throw
    // sensitivity stays consistent across Windows HiDPI (150%/200%) and macOS Retina.
    this.dragTrail.push({ t: now, x: moveCoord.x, y: moveCoord.y });
    this.dragTrail = trimTrail(this.dragTrail, now);
    this.dragTarget = { x: d.petX + dx, y: d.petY + dy };
    this.startDragFollow();
  }

  onPointerUp(e: PointerEvent, cancelled = false): void {
    const d = this.dragState;
    const wasDragging = d.dragging;
    const hadMenuOpen = Boolean(d.hadMenuOpen);
    const now = performance.now();
    d.active = false;
    d.dragging = false;
    d.hadMenuOpen = false;
    this.lastPointer = null;
    try {
      this.hitEl.releasePointerCapture?.(e.pointerId);
    } catch {
      /* ignore */
    }
    this.hitEl.classList.remove('dragging');
    this.stopDragFollow();
    this.stage.classList.remove('is-held');
    this.applyStageTransform();
    this.syncInputBusy();
    if (!wasDragging) {
      if (this.pendingWindowPos) {
        const p = this.pendingWindowPos;
        this.pendingWindowPos = null;
        this.pos = { x: p.x, y: p.y };
        this.updateBubblePlacement(p.x, p.y);
        this.markPoseDirty();
      }
      if (hadMenuOpen) {
        // This click only dismissed an open context menu: do not arm slingshot or fire click animation.
        this.justDragged = true;
        setTimeout(() => {
          this.justDragged = false;
        }, 120);
        this.lastPressAt = -Infinity;
        this.dragTrail = [];
        return;
      }
      // Only a clean, short click on an awake pet arms slingshot double-press.
      const pressDuration = now - d.pressT;
      if (!cancelled && !this.sleeping && pressDuration <= SLINGSHOT_MAX_CLICK_MS) {
        this.lastPressAt = now;
      } else {
        this.lastPressAt = -Infinity;
      }
      this.dragTrail = [];
      return;
    }
    this.pendingWindowPos = null;
    this.lastPressAt = -Infinity;
    if (this.pos) {
      this.justDragged = true;
      setTimeout(() => {
        this.justDragged = false;
      }, 100);
      if (!this.sleeping && !this.resumeStatusAnim()) {
        if (this.config.animations.idle.length) this.playOnce(pick(this.config.animations.idle, this.anim));
      }

      const k = this.coordScale();
      const releaseCoord = !cancelled ? this.reliableScreenCoord(e) : null;
      const hasReleaseCoord = releaseCoord !== null && !(releaseCoord.x === 0 && releaseCoord.y === 0 && (d.sx !== 0 || d.sy !== 0));
      const cssRx = hasReleaseCoord ? releaseCoord.x : null;
      const cssRy = hasReleaseCoord ? releaseCoord.y : null;
      const rx = cssRx !== null ? cssRx * k : null;
      const ry = cssRy !== null ? cssRy * k : null;

      // Compute exact clamped drop position where the cursor actually released.
      const rawDrop = hasReleaseCoord
        ? { x: d.petX + (releaseCoord.x - d.sx) * k, y: d.petY + (releaseCoord.y - d.sy) * k }
        : this.dragTarget ?? { x: this.pos.x, y: this.pos.y };
      const dropClamped = clampBoxToRegion({
        areas: this.geometry.areas,
        panels: this.geometry.panels,
        x: rawDrop.x,
        y: rawDrop.y,
        size: this.size,
        sideAllow: this.sideAllow,
        topAllow: this.topAllow,
        marginT: this.margin.t,
        allowNegativeWinY: this.allowNegativeWinY(),
        allowCross: true,
        pointer: rx !== null && ry !== null ? { x: rx, y: ry } : undefined,
      });
      const dropX = Math.round(dropClamped.x);
      const dropY = Math.round(dropClamped.y);
      const cssPetSize = k > 0 ? this.size / k : this.size;
      const sensitivity = this.throwSensitivity;

      if (!cancelled && d.sling && sensitivity > 0 && this.config.physics.throwPower > 0) {
        // Slingshot (double-click then pull): require deliberate pull distance.
        const pullX = dropX + this.halfW - d.anchorX!;
        const pullY = dropY + this.halfH - d.anchorY!;
        const dist = Math.hypot(pullX, pullY);
        const minSlingDist = Math.max(32, cssPetSize * SLINGSHOT_MIN_PULL_RATIO) / Math.sqrt(sensitivity);
        this.dragTrail = [];
        this.sendBounds(dropX, dropY);
        if (dist >= minSlingDist) {
          const rawPower = slingshotPower(dist, this.size);
          const v = slingshotVelocity(pullAngle(pullX, pullY), rawPower, this.config.physics.throwPower);
          this.emit('drag-end', { x: dropX, y: dropY, vx: v.vx, vy: v.vy });
          this.startThrow(dropX, dropY, v.vx, v.vy);
        } else {
          const hull = this.geometry.hull;
          if (hull.width > 0 && hull.height > 0) {
            this.customPos = {
              rx: (dropX + this.halfW - hull.x) / hull.width,
              ry: (dropY + this.halfH - hull.y) / hull.height,
            };
          }
          this.emit('drag-end', { x: dropX, y: dropY, vx: 0, vy: 0 });
        }
        return;
      }

      // Measure stillness BEFORE appending the release point so a brief pause before releasing
      // is never erased (which previously caused accidental throws on normal drags).
      const lastSampleBeforeUp = this.dragTrail[this.dragTrail.length - 1];
      const idleBeforeUpMs = lastSampleBeforeUp ? Math.max(0, now - lastSampleBeforeUp.t) : Infinity;
      const releaseDelta =
        lastSampleBeforeUp && cssRx !== null && cssRy !== null
          ? Math.hypot(cssRx - lastSampleBeforeUp.x, cssRy - lastSampleBeforeUp.y)
          : 0;

      if (cssRx !== null && cssRy !== null && !cancelled) {
        if (!lastSampleBeforeUp) {
          this.dragTrail.push({ t: now, x: cssRx, y: cssRy });
        } else if (releaseDelta >= 1) {
          this.dragTrail.push({ t: now, x: cssRx, y: cssRy });
        }
      }

      let cssVel: { vx: number; vy: number } | null = null;
      const stoppedBeforeUp = idleBeforeUpMs >= RELEASE_IDLE_MS && releaseDelta < 4;
      if (!cancelled && sensitivity > 0 && this.config.physics.throwPower > 0 && !stoppedBeforeUp) {
        const scaledMinDist = Math.min(60, Math.max(20, cssPetSize * 0.08));
        cssVel = estimateReleaseVelocity(this.dragTrail, now, this.config.physics, {
          sensitivity,
          minDistance: scaledMinDist,
          idleMs: idleBeforeUpMs,
        });
      }

      // Coalesced pointer fallback: only when timestamps were flattened (< MIN_SPAN_MS),
      // the user did not pause before releasing (<= 15ms), and genuinely flicked fast.
      if (
        !cssVel &&
        !cancelled &&
        sensitivity > 0 &&
        this.config.physics.throwPower > 0 &&
        !stoppedBeforeUp &&
        lastSampleBeforeUp &&
        cssRx !== null &&
        cssRy !== null
      ) {
        const firstSample = this.dragTrail[0];
        const trailSpanMs = firstSample ? lastSampleBeforeUp.t - firstSample.t : Infinity;
        const isCoalesced = this.dragTrail.length <= 2 || trailSpanMs < MIN_SPAN_MS;
        if (isCoalesced && idleBeforeUpMs <= 15) {
          const totalDx = cssRx - d.moveX;
          const totalDy = cssRy - d.moveY;
          const totalDist = Math.hypot(totalDx, totalDy);
          const minCoalescedDist = Math.max(MIN_THROW_DRAG_DIST * 1.5, cssPetSize * 0.12) / Math.sqrt(sensitivity);
          const dtMs = now - d.moveT;
          if (totalDist >= minCoalescedDist && dtMs >= MIN_SPAN_MS && dtMs <= RELEASE_WINDOW_MS) {
            const rawVx = (totalDx / dtMs) * 1000;
            const rawVy = (totalDy / dtMs) * 1000;
            const rawSpeed = Math.hypot(rawVx, rawVy);
            const deadZone = DEAD_ZONE_SPEED / sensitivity;
            if (rawSpeed >= deadZone) {
              const clampedSpeed = softClampSpeed(rawSpeed) * this.config.physics.throwPower;
              if (clampedSpeed > 0) {
                cssVel = { vx: (rawVx / rawSpeed) * clampedSpeed, vy: (rawVy / rawSpeed) * clampedSpeed };
              }
            }
          }
        }
      }

      this.dragTrail = [];
      let physVx = cssVel ? cssVel.vx * k : 0;
      let physVy = cssVel ? cssVel.vy * k : 0;
      const physSpeed = Math.hypot(physVx, physVy);
      if (physSpeed > MAX_THROW_SPEED) {
        const s = MAX_THROW_SPEED / physSpeed;
        physVx *= s;
        physVy *= s;
      }
      this.emit('drag-end', { x: dropX, y: dropY, vx: physVx, vy: physVy });
      this.sendBounds(dropX, dropY);
      if (cssVel) {
        this.startThrow(dropX, dropY, physVx, physVy);
      } else {
        const hull = this.geometry.hull;
        if (hull.width > 0 && hull.height > 0) {
          this.customPos = {
            rx: (dropX + this.halfW - hull.x) / hull.width,
            ry: (dropY + this.halfH - hull.y) / hull.height,
          };
        }
      }
    }
  }

  onClick(e: MouseEvent): void {
    const d = this.dragState;
    if (d.active || d.dragging || this.justDragged) return;
    this.stopThrow();
    this.stopMove();
    if (this.sleeping) {
      this.playClickSound();
      const front = this.front === 0 ? this.videoA : this.videoB;
      if (front) this.startSquash(front);
      this.requestWake();
      if (this.sleepPhase === 'start') {
        this.sleeping = false;
        this.sleepSet = null;
        this.sleepPhase = null;
        if ((this.config.animations.clicks ?? []).length) this.playOnce(pick(this.config.animations.clicks!));
      }
      this.emit('click', { x: e.clientX, y: e.clientY, button: 0, woke: true });
      return;
    }
    this.playClickSound();
    this.emit('click', { x: e.clientX, y: e.clientY, button: 0, woke: false });
    if (!(this.config.animations.clicks ?? []).length) return;
    this.pendingSquash = true;
    this.playOnce(pick(this.config.animations.clicks!));
  }

  onContextMenu(e: MouseEvent): void {
    e.preventDefault();
    const r = this.hitRect;
    const k = this.coordScale();
    const px = e.clientX * k - this.margin.l;
    const py = e.clientY * k - this.margin.t;
    const inBody = px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
    if (!inBody && !this.menuOpen) return;
    this.emit('context-menu', { x: e.clientX, y: e.clientY });
    this.openMenu(e.clientX, e.clientY);
  }

  private onMouseMove(e: MouseEvent): void {
    if (this.dragState.active) return;
    if (this.menuOpen) {
      this.syncInputRegions();
      return;
    }
    void e;
  }

  private onWindowBlur(): void {
    this.closeMenu();
  }

  // ── Click-through cooperation ──────────────────────────────────────────────

  private inputBusy(): boolean {
    return this.dragState.active || this.menuOpen;
  }

  private syncInputBusy(): void {
    this.syncInputRegions();
    const busy = this.inputBusy();
    if (busy === this.inputBusyFlag) return;
    this.inputBusyFlag = busy;
    this.emit('set-busy', { busy });
  }

  private syncInputRegions(): void {
    const rects: Array<{ x: number; y: number; width: number; height: number }> = [];
    const controls = [...document.querySelectorAll('#pet-menu.is-open, .pet-submenu.is-open')];
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const k = this.coordScale();
        rects.push({ x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k });
      }
    }
    this.emit('input-regions', { rects });
  }

  setInteractive(flag: boolean): void {
    const next = !!flag;
    if (next === this.interactiveFlag) return;
    this.interactiveFlag = next;
    this.emit('set-interactive', { interactive: next });
  }

  // ── Click sound ────────────────────────────────────────────────────────────

  private playClickSound(): void {
    const src = this.config.clickSound;
    if (!src) return;
    const now = Date.now();
    if (now - this.lastClickSoundAt < CLICK_SOUND_MS) return;
    this.lastClickSoundAt = now;
    try {
      if (!this.clickAudio) this.clickAudio = new Audio(src);
      this.clickAudio.volume = CLICK_SOUND_VOLUME;
      this.clickAudio.currentTime = 0;
      const p = this.clickAudio.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      /* audio unavailable */
    }
  }

  // ── Context menu ───────────────────────────────────────────────────────────

  private menuItems: MenuNode[] = [];
  private menuAnchorLeft = 4;
  private openSubmenus: Array<{
    depth: number;
    parentEl: HTMLElement;
    subEl: HTMLElement;
    side: 'right' | 'left' | 'top' | 'bottom' | 'overlay';
    parentAnchorLeft: number;
  }> = [];

  setMenuItems(items: MenuNode[]): void {
    this.menuItems = items;
    if (this.menuOpen) {
      this.closeAllSubmenus();
      const tree = this.buildMenuTree();
      if (tree.length === 0) {
        this.closeMenu();
        return;
      }
      this.renderMenu(tree);
      this.repositionOpenMenu();
      this.syncInputRegions();
    }
  }

  private buildMenuTree(): MenuNode[] {
    return this.normalizeMenuNodes(this.menuItems);
  }

  private normalizeMenuNode(node: MenuNode): MenuNode | null {
    if (node.id === '-') return { id: '-', label: '' };
    if (node.disabled) return null;
    if (node.children !== undefined) {
      const children = this.normalizeMenuNodes(node.children);
      if (children.length === 0) return null;
      return { ...node, children };
    }
    return { ...node };
  }

  private normalizeMenuNodes(nodes: MenuNode[]): MenuNode[] {
    if (!nodes.length) return [];
    const grouped = new Map<string, MenuNode[]>();
    for (const it of nodes) {
      if (it.id === '-' || it.disabled) continue;
      const g = it.group ?? '';
      if (!g) continue;
      if (!grouped.has(g)) grouped.set(g, []);
      grouped.get(g)!.push(it);
    }
    const emittedGroups = new Set<string>();
    const raw: MenuNode[] = [];
    for (const it of nodes) {
      if (it.id === '-') {
        raw.push({ id: '-', label: '' });
        continue;
      }
      if (it.disabled) continue;
      const g = it.group ?? '';
      if (!g) {
        const normalized = this.normalizeMenuNode(it);
        if (normalized) raw.push(normalized);
        continue;
      }
      if (emittedGroups.has(g)) continue;
      emittedGroups.add(g);
      const list = grouped
        .get(g)!
        .map((x) => this.normalizeMenuNode(x))
        .filter((x): x is MenuNode => x !== null);
      if (list.length === 1) {
        raw.push(list[0]!);
      } else if (list.length > 1) {
        raw.push({ id: 'group:' + g, label: g, children: list });
      }
    }
    const items: MenuNode[] = [];
    for (const node of raw) {
      if (node.id === '-') {
        if (items.length === 0 || items[items.length - 1]!.id === '-') continue;
      }
      items.push(node);
    }
    if (items.length > 0 && items[items.length - 1]!.id === '-') {
      items.pop();
    }
    return items;
  }

  openMenu(x: number, y: number): void {
    this.stopMove();
    const tree = this.buildMenuTree();
    if (tree.length === 0) {
      this.closeMenu();
      return;
    }
    this.menuOpen = true;
    this.renderMenu(tree);
    this.menuEl.classList.add('is-open');
    this.positionMenuAt(x, y);
    this.syncInputBusy();
  }

  private detectScreenAvailScale(winOriginX: number, winOriginY: number, panel: Rect | null): number {
    if (this.logicalSpace || typeof window === 'undefined' || !window.screen) return 0;
    const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
    const aw = Number(scr.availWidth);
    const ah = Number(scr.availHeight);
    const ax = Number(scr.availLeft);
    const ay = Number(scr.availTop);
    if (!(aw > 0 && ah > 0 && Number.isFinite(ax) && Number.isFinite(ay))) return 0;

    const dpr = this.dpr();
    const rawSx = Number(window.screenX);
    const rawSy = Number(window.screenY);
    const match1 =
      Number.isFinite(rawSx) &&
      Number.isFinite(rawSy) &&
      Math.abs(rawSx - winOriginX) <= 4 &&
      Math.abs(rawSy - winOriginY) <= 4;
    const matchDpr =
      dpr !== 1 &&
      Number.isFinite(rawSx) &&
      Number.isFinite(rawSy) &&
      Math.abs(rawSx * dpr - winOriginX) <= 4 &&
      Math.abs(rawSy * dpr - winOriginY) <= 4;

    if (matchDpr && !match1) return dpr;
    if (match1 && !matchDpr) return 1;
    if (match1 && matchDpr) {
      const panelW = panel ? panel.width : aw;
      return dpr !== 1 && Math.abs(scr.width * dpr - panelW) < Math.abs(scr.width - panelW) ? dpr : 1;
    }
    return 0;
  }

  private readScreenWorkArea(): ScreenWorkArea | undefined {
    if (this.logicalSpace || typeof window === 'undefined' || !window.screen) return undefined;
    const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
    const aw = Number(scr.availWidth);
    const ah = Number(scr.availHeight);
    const ax = Number(scr.availLeft);
    const ay = Number(scr.availTop);
    if (!(aw > 0 && ah > 0 && Number.isFinite(ax) && Number.isFinite(ay))) return undefined;
    const winX = this.pos ? this.pos.x - this.margin.l : 0;
    const winY = this.pos ? this.pos.y - this.margin.t : 0;
    const cx = this.pos ? this.pos.x + this.halfW : this.margin.l + this.halfW;
    const cy = this.pos ? this.pos.y + this.halfH : this.margin.t + this.halfH;
    const area = this.geometry.areas.length ? resolveRect(this.geometry.areas, cx, cy) : null;
    const panel =
      area && this.geometry.panels.length === this.geometry.areas.length
        ? this.geometry.panels[this.geometry.areas.indexOf(area)] ?? area
        : area;
    let scale = this.detectScreenAvailScale(winX, winY, panel);
    if (scale === 0 && !panel) scale = 1;
    if (scale === 0) return undefined;
    return {
      winX: Math.round(winX),
      winY: Math.round(winY),
      x: Math.round(ax * scale),
      y: Math.round(ay * scale),
      width: Math.round(aw * scale),
      height: Math.round(ah * scale),
    };
  }

  private getVisibleScreenArea(): Rect | null {
    const winOriginX = this.pos ? this.pos.x - this.margin.l : 0;
    const winOriginY = this.pos ? this.pos.y - this.margin.t : 0;
    const cx = this.pos ? this.pos.x + this.halfW : this.margin.l + this.halfW;
    const cy = this.pos ? this.pos.y + this.halfH : this.margin.t + this.halfH;
    const areas = this.geometry.areas;
    const panels = this.geometry.panels;
    let rect: Rect | null = areas.length > 0 ? resolveRect(areas, cx, cy) ?? areas[0]! : null;
    const panel: Rect | null =
      rect && panels.length === areas.length ? panels[areas.indexOf(rect)] ?? rect : rect;

    if (!this.logicalSpace && typeof window !== 'undefined' && window.screen) {
      const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
      const aw = Number(scr.availWidth);
      const ah = Number(scr.availHeight);
      const ax = Number(scr.availLeft);
      const ay = Number(scr.availTop);
      if (aw > 0 && ah > 0 && Number.isFinite(ax) && Number.isFinite(ay)) {
        let scale = this.detectScreenAvailScale(winOriginX, winOriginY, panel);
        if (scale === 0 && !rect) scale = 1;
        if (scale > 0) {
          const work: Rect = {
            x: ax * scale,
            y: ay * scale,
            width: aw * scale,
            height: ah * scale,
          };
          if (rect) {
            const ix1 = Math.max(rect.x, work.x);
            const iy1 = Math.max(rect.y, work.y);
            const ix2 = Math.min(rect.x + rect.width, work.x + work.width);
            const iy2 = Math.min(rect.y + rect.height, work.y + work.height);
            if (ix2 - ix1 >= 40 && iy2 - iy1 >= 40) {
              rect = { x: ix1, y: iy1, width: ix2 - ix1, height: iy2 - iy1 };
            } else if (!this.pos) {
              rect = work;
            }
          } else {
            rect = work;
          }
        }
      }
    }
    return rect;
  }

  private getVisibleWindowBounds(): LocalBounds {
    const winOriginX = this.pos ? this.pos.x - this.margin.l : 0;
    const winOriginY = this.pos ? this.pos.y - this.margin.t : 0;
    return computeVisibleWindowBounds({
      winOriginX,
      winOriginY,
      coordScale: this.coordScale(),
      viewW: window.innerWidth,
      viewH: window.innerHeight,
      screenArea: this.getVisibleScreenArea(),
    });
  }

  private positionMenuAt(x: number, y: number): void {
    this.menuEl.style.maxHeight = '';
    const rect = this.menuEl.getBoundingClientRect();
    const bounds = this.getVisibleWindowBounds();
    const placed = resolveMenuPosition({
      x,
      y,
      menuW: rect.width,
      menuH: rect.height,
      bounds,
      pad: 6,
    });
    if (rect.height > placed.maxHeight) {
      this.menuEl.style.maxHeight = placed.maxHeight + 'px';
    }
    this.menuAnchorLeft = placed.x;
    this.menuEl.style.left = placed.x + 'px';
    this.menuEl.style.top = placed.y + 'px';
  }

  private repositionOpenMenu(): void {
    const curLeft = this.menuAnchorLeft;
    const curTop = parseFloat(this.menuEl.style.top) || 4;
    this.positionMenuAt(curLeft, curTop);
  }

  closeMenu(): void {
    if (!this.menuOpen) return;
    this.menuOpen = false;
    this.menuEl.classList.remove('is-open');
    this.menuEl.innerHTML = '';
    this.closeAllSubmenus();
    this.syncInputBusy();
  }

  private closeSubmenusAfterDepth(depth: number): void {
    while (this.openSubmenus.length > 0 && this.openSubmenus[this.openSubmenus.length - 1]!.depth > depth) {
      const entry = this.openSubmenus.pop()!;
      entry.subEl.remove();
      entry.parentEl.style.left = entry.parentAnchorLeft + 'px';
    }
  }

  private closeAllSubmenus(): void {
    while (this.openSubmenus.length > 0) {
      const entry = this.openSubmenus.pop()!;
      entry.subEl.remove();
      entry.parentEl.style.left = entry.parentAnchorLeft + 'px';
    }
    for (const el of [...document.querySelectorAll('.pet-submenu')]) el.remove();
  }

  private renderMenu(tree = this.buildMenuTree()): void {
    this.menuEl.innerHTML = '';
    for (const node of tree) this.menuEl.appendChild(this.renderMenuNode(node, this.menuEl, 0));
  }

  private renderMenuNode(node: MenuNode, container: HTMLElement, depth: number): HTMLElement {
    if (node.id === '-') {
      const sep = document.createElement('div');
      sep.className = 'pet-menu-sep';
      return sep;
    }
    const el = document.createElement('div');
    el.className = 'pet-menu-item';
    const label = document.createElement('span');
    label.textContent = node.label;
    el.appendChild(label);
    if (node.hint) {
      const hint = document.createElement('span');
      hint.className = 'hint';
      hint.textContent = node.hint;
      el.appendChild(hint);
    }
    if (node.children && node.children.length) {
      const chev = document.createElement('span');
      chev.className = 'chev';
      chev.textContent = '▸';
      el.appendChild(chev);
      let sub: HTMLElement | null = null;
      el.addEventListener('mouseenter', () => {
        this.closeSubmenusAfterDepth(depth);
        const parentAnchorLeft =
          container === this.menuEl
            ? this.menuAnchorLeft
            : parseFloat(container.style.left) || container.getBoundingClientRect().left;
        if (container === this.menuEl) {
          this.menuEl.style.left = this.menuAnchorLeft + 'px';
        }
        const cr = container.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        sub = document.createElement('div');
        sub.className = 'pet-submenu is-open';
        for (const child of node.children!) sub.appendChild(this.renderMenuNode(child, sub, depth + 1));
        // 级联子菜单挂 body、在可见工作区坐标定位：与父菜单并排（不堆叠遮挡），
        // 同时避开其它已展开的祖先菜单，支持三级及以上任意深度级联。
        document.body.appendChild(sub);
        const bounds = this.getVisibleWindowBounds();
        sub.style.maxHeight = '';
        const sr = sub.getBoundingClientRect();
        const avoidRects: LocalBounds[] = [];
        if (depth > 0 && this.menuEl) {
          const mr = this.menuEl.getBoundingClientRect();
          avoidRects.push({ left: mr.left, top: mr.top, right: mr.right, bottom: mr.bottom });
        }
        for (const entry of this.openSubmenus) {
          if (entry.parentEl === container) continue;
          const er = entry.subEl.getBoundingClientRect();
          avoidRects.push({ left: er.left, top: er.top, right: er.right, bottom: er.bottom });
        }
        const placed = resolveSubmenuPosition({
          parentRect: { left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom },
          itemRect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
          subW: sr.width,
          subH: sr.height,
          bounds,
          pad: 6,
          bridge: 2,
          avoidRects,
        });
        if (placed.adjustedParentX !== undefined) {
          container.style.left = placed.adjustedParentX + 'px';
        }
        if (sr.height > placed.maxHeight) {
          sub.style.maxHeight = placed.maxHeight + 'px';
        }
        sub.style.left = placed.x + 'px';
        sub.style.top = placed.y + 'px';
        this.openSubmenus.push({
          depth: depth + 1,
          parentEl: container,
          subEl: sub,
          side: placed.side,
          parentAnchorLeft,
        });
        this.syncInputRegions();
      });
      el.addEventListener('mouseleave', (e) => {
        const to = e.relatedTarget as HTMLElement | null;
        if (to && sub && sub.contains(to)) return;
      });
    } else {
      el.addEventListener('mouseenter', () => {
        const nextEntry = this.openSubmenus[depth];
        if (nextEntry && nextEntry.side !== 'top' && nextEntry.side !== 'bottom') {
          this.closeSubmenusAfterDepth(depth);
          this.syncInputRegions();
        }
      });
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.dispatchMenuAction(node.id);
        this.closeMenu();
      });
    }
    return el;
  }

  private dispatchMenuAction(id: string): void {
    if (id.startsWith('group:')) return;
    this.emit('menu-click', { menuId: id });
  }

  // ── Host commands ──────────────────────────────────────────────────────────

  dispatch(cmd: HostCommand): void {
    switch (cmd.t) {
      case 'play': {
        if (this.sleeping) {
          this.refuseWhileSleeping();
          if (cmd.playbackId) this.emit('playback', { playbackId: cmd.playbackId, status: 'cancelled', reason: 'sleeping' });
          return;
        }
        if (cmd.url) {
          this.stopMove();
          this.playUrlOnce(cmd.url, cmd.playbackId ?? null);
          return;
        }
        if (cmd.facing) this.facing = cmd.facing;
        if (cmd.squash) this.pendingSquash = true;
        // Optional simultaneous move: the move driver animates the window while
        // the animation plays; without `move` stop any in-progress wander move.
        if (cmd.move) {
          this.moveToCenter(cmd.move.x, cmd.move.y, cmd.move.mode, cmd.move.duration ?? 0);
        } else {
          this.stopMove();
        }
        if (cmd.loop) {
          this.anim = cmd.name!;
          this.once = false;
          this.switchTo(cmd.name!, false, cmd.playbackId ?? null);
        } else {
          this.playOnce(cmd.name!, cmd.playbackId ?? null);
        }
        return;
      }
      case 'say':
        if (cmd.clear) {
          this.clearSay();
          return;
        }
        this.showSay(cmd.text, cmd.image, cmd.duration, cmd.anim ?? false, cmd.facing);
        return;
      case 'menu':
        this.setMenuItems(cmd.items);
        return;
      case 'move':
        this.moveToCenter(cmd.x, cmd.y, cmd.mode, cmd.duration ?? 0);
        return;
      case 'throw':
        this.throwWith(cmd.angle, cmd.power, cmd.acrossScreens);
        return;
      case 'throw-across-screens':
        this.throwAcrossScreens = Boolean(cmd.enabled);
        (this.config as { throwAcrossScreens?: boolean }).throwAcrossScreens = this.throwAcrossScreens;
        return;
      case 'throw-sensitivity':
        this.throwSensitivity = normalizeThrowSensitivity(cmd.sensitivity, DEFAULT_THROW_SENSITIVITY);
        (this.config as { throwSensitivity?: number }).throwSensitivity = this.throwSensitivity;
        (this.config.physics as { throwSensitivity?: number }).throwSensitivity = this.throwSensitivity;
        return;
      case 'sleep':
        this.setSleep({ sleeping: true, start: cmd.start, loop: cmd.loop, end: cmd.end });
        return;
      case 'wake':
        this.setSleep({ sleeping: false });
        return;
      case 'freeze':
        this.applyFreeze(cmd.frozen);
        return;
      case 'set-config':
        this.applyNewConfig(cmd.config);
        return;
      case 'resize':
        this.applyResize(cmd.config, cmd.x, cmd.y);
        return;
      case 'geometry':
        this.setGeometry(cmd.geometry, cmd.home);
        return;
      case 'window-pos': {
        const nextX = Math.round(cmd.x);
        const nextY = Math.round(cmd.y);
        if (!this.dragState.active && !this.throwState && !this.moveRef && !this.posFollowRef) {
          this.pos = { x: nextX, y: nextY };
          this.updateBubblePlacement(this.pos.x, this.pos.y);
          this.markPoseDirty();
        } else if (this.dragState.active && !this.dragState.dragging) {
          this.pendingWindowPos = { x: nextX, y: nextY };
          this.pos = { x: nextX, y: nextY };
          this.dragState.petX = nextX;
          this.dragState.petY = nextY;
          this.dragState.anchorX = nextX + this.halfW;
          this.dragState.anchorY = nextY + this.halfH;
          this.updateBubblePlacement(nextX, nextY);
        }
        return;
      }
      case 'hit':
        this.onDeskHit(cmd.vx, cmd.vy);
        return;
      case 'home':
        this.goHome();
        return;
      case 'squash':
        this.startSquash(this.front === 0 ? this.videoA : this.videoB, cmd.amount);
        return;
      case 'status':
        this.setStatus(cmd.level, cmd.text ?? null, cmd.terminal ?? false);
        return;
      case 'status-clear':
        this.clearStatus();
        return;
      case 'click-through':
        this.applyClickThrough(cmd.mode);
        return;
      case 'sound':
        this.playClickSound();
        return;
    }
  }

  private applyClickThrough(mode: ClickThroughMode): void {
    (this.config as { clickThrough?: ClickThroughMode }).clickThrough = mode;
    if (mode === true) {
      this.closeMenu();
      if (this.dragState.active) {
        this.dragState.active = false;
        this.dragState.dragging = false;
        this.hitEl.classList.remove('dragging');
        this.stage.classList.remove('is-held');
        this.stopDragFollow();
        this.syncInputBusy();
      }
    }
  }

  private applyNewConfig(config: RendererConfig): void {
    Object.assign(this.config as unknown as Record<string, unknown>, config as unknown as Record<string, unknown>);
    this.geometry = config.geometry;
    this.throwAcrossScreens = config.throwAcrossScreens ?? !config.physics.confineToScreen;
    this.throwSensitivity = normalizeThrowSensitivity(
      config.throwSensitivity ?? config.physics.throwSensitivity,
      DEFAULT_THROW_SENSITIVITY,
    );
    this.logicalSpace = config.logicalSpace === true;
    this.motionScale = config.motionScale && config.motionScale > 0 ? config.motionScale : 1;
    this.recomputeLayoutMetrics();
    this.space = null;
    this.applyLayout();
    if (this.pos) this.updateBubblePlacement(this.pos.x, this.pos.y);
    this.renderBubble();
  }

  private applyResize(config: RendererConfig, x: number, y: number): void {
    if (this.menuOpen) this.closeMenu();
    if (this.throwState) this.stopThrow();
    if (this.moveRef || this.posFollowRef) this.stopMove();
    if (this.dragState.active) {
      this.dragState.active = false;
      this.dragState.dragging = false;
      this.lastPointer = null;
      this.hitEl.classList.remove('dragging');
      this.stage.classList.remove('is-held');
      this.stopDragFollow();
      this.applyStageTransform();
      this.syncInputBusy();
    }
    Object.assign(this.config as unknown as Record<string, unknown>, config as unknown as Record<string, unknown>);
    this.geometry = config.geometry;
    this.throwAcrossScreens = config.throwAcrossScreens ?? !config.physics.confineToScreen;
    this.throwSensitivity = normalizeThrowSensitivity(
      config.throwSensitivity ?? config.physics.throwSensitivity,
      DEFAULT_THROW_SENSITIVITY,
    );
    this.logicalSpace = config.logicalSpace === true;
    this.motionScale = config.motionScale && config.motionScale > 0 ? config.motionScale : 1;
    this.recomputeLayoutMetrics();
    this.space = null;
    this.applyLayout();
    this.renderBubble();

    const clamped = clampBoxToRegion({
      areas: this.geometry.areas,
      panels: this.geometry.panels,
      x,
      y,
      size: this.size,
      sideAllow: this.sideAllow,
      topAllow: this.topAllow,
      marginT: this.margin.t,
      allowNegativeWinY: this.allowNegativeWinY(),
      allowCross: false,
    });
    this.pos = { x: Math.round(clamped.x), y: Math.round(clamped.y) };
    const hull = this.geometry.hull;
    if (hull.width > 0 && hull.height > 0) {
      this.customPos = {
        rx: (this.pos.x + this.halfW - hull.x) / hull.width,
        ry: (this.pos.y + this.halfH - hull.y) / hull.height,
      };
    }
    this.updateBubblePlacement(this.pos.x, this.pos.y);
    this.reportPose();
  }

  /** Boot: place the pet and start the chain. */
  start(): void {
    this.position();
    if (this.config.animations.idle.length) {
      this.playOnce(pick(this.config.animations.idle));
    }
    const screenWorkArea = this.readScreenWorkArea();
    this.emit('ready', { petId: this.config.petId, ...(screenWorkArea ? { screenWorkArea } : {}) });
  }
}
