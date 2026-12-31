/**
 * Declarative StageView — renders all pet nodes, bubbles, and multi-level
 * context menus inside the stage viewport and forwards raw user input events
 * to the Host engine. Zero domain state duplication.
 */
import {
  CLICK_SOUND_MS,
  CLICK_SOUND_VOLUME,
  CANVAS_H,
  CANVAS_W,
} from '../core/constants.js';
import { BubbleView } from './bubble-view.js';
import { MenuView } from './menu-view.js';
import { DualVideoPlayer } from './video-player.js';
import type {
  ClickThroughMode,
  Facing,
  InteractiveRect,
  MenuNode,
  PetVisualState,
  ScreenWorkArea,
  StageFontSpec,
  ViewCommand,
  ViewEvent,
} from '../types.js';

declare global {
  interface Window {
    __petViewDispatch__?: (cmd: ViewCommand) => void;
    ipc?: { postMessage: (msg: string) => void };
  }
}

export interface StageBootstrap {
  rootEl: HTMLElement;
  menuLayerEl: HTMLElement;
}

export function readScreenWorkArea(): ScreenWorkArea | undefined {
  if (typeof window === 'undefined' || !window.screen) return undefined;
  const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
  const aw = Number(scr.availWidth);
  const ah = Number(scr.availHeight);
  const ax = Number(scr.availLeft);
  const ay = Number(scr.availTop);
  if (!(aw > 0 && ah > 0 && Number.isFinite(ax) && Number.isFinite(ay))) return undefined;
  const dpr = window.devicePixelRatio || 1;
  const innerW = Number(window.innerWidth) || 0;
  const scrW = Number(scr.width) || 0;
  const scale = dpr !== 1 && innerW > 0 && Math.abs(innerW * dpr - scrW) < Math.abs(innerW - scrW) ? dpr : 1;
  return {
    winX: Math.round(Number(window.screenX) || 0),
    winY: Math.round(Number(window.screenY) || 0),
    x: Math.round(ax * scale),
    y: Math.round(ay * scale),
    width: Math.round(aw * scale),
    height: Math.round(ah * scale),
  };
}

class PetNodeView {
  readonly id: string;
  readonly rootEl: HTMLElement;
  readonly stageEl: HTMLElement;
  readonly hitEl: HTMLElement;
  readonly bubbleView: BubbleView;
  readonly videoPlayer: DualVideoPlayer;
  state: PetVisualState;

  constructor(
    initial: PetVisualState,
    container: HTMLElement,
    isMacWebKit: boolean,
    private readonly view: StageView,
  ) {
    this.id = initial.id;
    this.state = initial;
    this.rootEl = document.createElement('div');
    this.rootEl.className = 'pet-entity';
    this.rootEl.dataset.petId = initial.id;

    this.stageEl = document.createElement('div');
    this.stageEl.className = 'pet-stage';

    this.hitEl = document.createElement('div');
    this.hitEl.className = 'pet-hit';

    this.bubbleView = new BubbleView(this.rootEl);
    this.rootEl.appendChild(this.stageEl);
    this.rootEl.appendChild(this.hitEl);
    container.appendChild(this.rootEl);

    this.videoPlayer = new DualVideoPlayer(this.stageEl, isMacWebKit, {
      onEnded: (seq, name, source) => this.view.sendEvent({ t: 'video-ended', petId: this.id, seq, name, source }),
      onDuration: (seq, durationSec) => this.view.sendEvent({ t: 'video-duration', petId: this.id, seq, durationSec }),
      onError: (seq, reason) => this.view.sendEvent({ t: 'video-error', petId: this.id, seq, reason }),
    });

    this.hitEl.addEventListener('pointerdown', (e) => this.view.handlePointerDown(this.id, e));
    this.hitEl.addEventListener('mousedown', (e) => this.view.handleMouseDownFallback(this.id, e));
    this.hitEl.addEventListener('click', (e) => this.view.handleClick(this.id, e));
    this.hitEl.addEventListener('contextmenu', (e) => this.view.handleContextMenu(this.id, e));
    this.applyState(initial, true);
  }

  applyState(next: PetVisualState, forceVideo = false): void {
    const prevVideoSeq = this.state.video?.seq;
    this.state = next;
    this.rootEl.style.display = next.visible ? 'block' : 'none';
    this.rootEl.style.width = `${next.size}px`;
    this.rootEl.style.height = `${(next.size * 9) / 16}px`;
    this.rootEl.style.transform = `translate3d(${Math.round(next.x)}px, ${Math.round(next.y)}px, 0)`;
    this.rootEl.style.zIndex = String(next.zIndex);

    const h = (next.size * 9) / 16;
    const hb = next.hitBox;
    this.hitEl.style.left = `${((hb.x0 / CANVAS_W) * next.size).toFixed(2)}px`;
    this.hitEl.style.top = `${((hb.y0 / CANVAS_H) * h).toFixed(2)}px`;
    this.hitEl.style.width = `${(((hb.x1 - hb.x0) / CANVAS_W) * next.size).toFixed(2)}px`;
    this.hitEl.style.height = `${(((hb.y1 - hb.y0) / CANVAS_H) * h).toFixed(2)}px`;
    this.hitEl.classList.toggle('is-held', next.held);
    this.applyStageTransform(next.held, next.tiltDeg);
    this.videoPlayer.setFacing(next.facing);
    this.bubbleView.render(next.bubble);
    const { width: vw, height: vh } = this.view.getViewportSize();
    this.bubbleView.positionForPet(next.x, next.y, next.size, next.bubble, vw, vh);

    if (next.video && (forceVideo || next.video.seq !== prevVideoSeq)) {
      this.videoPlayer.play(next.video);
    }
  }

  private applyStageTransform(held: boolean, tiltDeg: number): void {
    if (held || !Number.isFinite(tiltDeg) || Math.abs(tiltDeg) < 0.05) {
      this.stageEl.style.transform = '';
      return;
    }
    this.stageEl.style.transform = `rotate(${tiltDeg.toFixed(2)}deg)`;
  }

  playVideoDirect(state: NonNullable<PetVisualState['video']>): void {
    this.state = { ...this.state, video: state, facing: state.facing };
    this.videoPlayer.setFacing(state.facing);
    this.videoPlayer.play(state);
  }

  dispose(): void {
    this.videoPlayer.dispose();
    this.rootEl.remove();
  }
}

export class StageView {
  private readonly rootEl: HTMLElement;
  private readonly pets = new Map<string, PetNodeView>();
  private readonly menuView: MenuView;
  private isMacWebKit = false;
  private stageScreenWidth = 0;
  private activePointerPetId: string | null = null;
  private lastDownAt = 0;
  private lastUpAt = 0;
  private clickAudio: HTMLAudioElement | null = null;
  private lastClickSoundAt = 0;
  private clickThroughMode: ClickThroughMode = 'auto';

  constructor(rootEl: HTMLElement, menuLayerEl: HTMLElement) {
    this.rootEl = rootEl;
    this.menuView = new MenuView(menuLayerEl, {
      onMenuClick: (petId, menuId) => this.sendEvent({ t: 'menu-click', petId, menuId }),
      onMenuClosed: (petId) => this.sendEvent({ t: 'menu-closed', petId }),
      onMenuRects: (rects) => this.sendEvent({ t: 'menu-rects', rects }),
    });

    window.addEventListener('pointermove', (e) => this.handlePointerMove(e as PointerEvent));
    window.addEventListener('mousemove', (e) => this.handleMouseMoveFallback(e));
    window.addEventListener('pointerup', (e) => this.handlePointerUp(e as PointerEvent, false));
    window.addEventListener('mouseup', (e) => this.handleMouseUpFallback(e));
    window.addEventListener('pointercancel', (e) => this.handlePointerUp(e as PointerEvent, true));
    window.addEventListener('blur', () => {
      // Never abort an active drag when macOS transitions window focus mid-gesture.
      if (this.activePointerPetId) return;
      this.menuView.close(false);
      this.sendEvent({ t: 'blur' });
    });
    window.addEventListener('resize', () => this.repositionAllBubbles());
  }

  sendEvent(ev: ViewEvent): void {
    try {
      window.ipc?.postMessage(JSON.stringify(ev));
    } catch {
      /* bridge unavailable */
    }
  }

  getViewportSize(): { width: number; height: number } {
    return {
      width: Number(window.innerWidth) || this.stageScreenWidth || 800,
      height: Number(window.innerHeight) || 600,
    };
  }

  getCssToScreenScale(): number {
    const vw = Number(window.innerWidth) || 0;
    if (this.stageScreenWidth > 0 && vw > 0) {
      return this.stageScreenWidth / vw;
    }
    return 1;
  }

  start(): void {
    const vw = Number(window.innerWidth) || 800;
    const vh = Number(window.innerHeight) || 600;
    const scrW = Number(window.screen?.width) || vw;
    const scrH = Number(window.screen?.height) || vh;
    const dpr = Number(window.devicePixelRatio) || 1;
    const screenWorkArea = readScreenWorkArea();
    this.sendEvent({
      t: 'ready',
      viewportWidth: vw,
      viewportHeight: vh,
      screenWidth: scrW,
      screenHeight: scrH,
      dpr,
      ...(screenWorkArea ? { screenWorkArea } : {}),
    });
  }

  dispatch(cmd: ViewCommand): void {
    switch (cmd.t) {
      case 'stage-init': {
        this.isMacWebKit = cmd.isMacWebKit;
        this.stageScreenWidth = cmd.width;
        this.applyFont(cmd.font);
        return;
      }
      case 'pet-upsert': {
        const existing = this.pets.get(cmd.pet.id);
        if (existing) {
          existing.applyState(cmd.pet, false);
        } else {
          this.pets.set(cmd.pet.id, new PetNodeView(cmd.pet, this.rootEl, this.isMacWebKit, this));
        }
        return;
      }
      case 'pet-patch': {
        const node = this.pets.get(cmd.id);
        if (!node) return;
        const merged: PetVisualState = { ...node.state, ...cmd.patch };
        node.applyState(merged, false);
        return;
      }
      case 'pet-remove': {
        const node = this.pets.get(cmd.id);
        if (!node) return;
        node.dispose();
        this.pets.delete(cmd.id);
        return;
      }
      case 'play-video': {
        const node = this.pets.get(cmd.id);
        node?.playVideoDirect(cmd.video);
        return;
      }
      case 'squash': {
        const node = this.pets.get(cmd.id);
        node?.videoPlayer.startSquash(cmd.depth);
        return;
      }
      case 'menu-open': {
        this.menuView.open({
          petId: cmd.petId,
          x: cmd.x,
          y: cmd.y,
          items: cmd.items,
          bounds: cmd.bounds,
          fontFamily: cmd.fontFamily,
        });
        return;
      }
      case 'menu-close': {
        if (!cmd.petId || this.menuView.getOpenPetId() === cmd.petId) {
          this.menuView.close(false);
        }
        return;
      }
      case 'click-sound': {
        this.playSound(cmd.src);
        return;
      }
      case 'click-through': {
        this.clickThroughMode = cmd.mode;
        if (cmd.mode === true) {
          this.menuView.close(true);
          this.activePointerPetId = null;
        }
        return;
      }
    }
  }

  handlePointerDown(petId: string, e: PointerEvent): void {
    if (e.button !== 0) return;
    const now = performance.now();
    if (now - this.lastDownAt < 40 && this.activePointerPetId === petId) return;
    const node = this.pets.get(petId);
    if (!node) return;
    e.preventDefault();
    this.lastDownAt = now;
    this.activePointerPetId = petId;
    try {
      node.hitEl.setPointerCapture?.(e.pointerId);
    } catch {
      /* optional */
    }
    const scale = this.getCssToScreenScale();
    this.sendEvent({
      t: 'pointer-down',
      petId,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.clientX,
      screenY: e.clientY,
      button: e.button,
      buttons: e.buttons || 1,
      pointerId: e.pointerId || 1,
      cssToScreenScale: scale,
    });
  }

  handleMouseDownFallback(petId: string, e: MouseEvent): void {
    if (e.button !== 0) return;
    const now = performance.now();
    if (now - this.lastDownAt < 60 && this.activePointerPetId === petId) return;
    const node = this.pets.get(petId);
    if (!node) return;
    e.preventDefault();
    this.lastDownAt = now;
    this.activePointerPetId = petId;
    const scale = this.getCssToScreenScale();
    this.sendEvent({
      t: 'pointer-down',
      petId,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.clientX,
      screenY: e.clientY,
      button: e.button,
      buttons: e.buttons || 1,
      pointerId: 1,
      cssToScreenScale: scale,
    });
  }

  handlePointerMove(e: PointerEvent): void {
    const petId = this.activePointerPetId;
    if (!petId) return;
    // WebKit on macOS can report `e.buttons === 0` during the first drag frames right after
    // an unfocused window gains focus; keep button held until pointerup/mouseup fires.
    const scale = this.getCssToScreenScale();
    this.sendEvent({
      t: 'pointer-move',
      petId,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.clientX,
      screenY: e.clientY,
      buttons: e.buttons || 1,
      pointerId: e.pointerId || 1,
      cssToScreenScale: scale,
    });
  }

  handleMouseMoveFallback(e: MouseEvent): void {
    const petId = this.activePointerPetId;
    if (!petId) return;
    const scale = this.getCssToScreenScale();
    this.sendEvent({
      t: 'pointer-move',
      petId,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.clientX,
      screenY: e.clientY,
      buttons: e.buttons || 1,
      pointerId: 1,
      cssToScreenScale: scale,
    });
  }

  handlePointerUp(e: PointerEvent, cancelled: boolean): void {
    const petId = this.activePointerPetId;
    if (!petId) return;
    const now = performance.now();
    this.lastUpAt = now;
    this.activePointerPetId = null;
    const node = this.pets.get(petId);
    try {
      node?.hitEl.releasePointerCapture?.(e.pointerId);
    } catch {
      /* optional */
    }
    const scale = this.getCssToScreenScale();
    this.sendEvent({
      t: 'pointer-up',
      petId,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.clientX,
      screenY: e.clientY,
      buttons: e.buttons,
      pointerId: e.pointerId || 1,
      cssToScreenScale: scale,
      cancelled,
    });
  }

  handleMouseUpFallback(e: MouseEvent): void {
    const petId = this.activePointerPetId;
    if (!petId) return;
    if (performance.now() - this.lastUpAt < 40) return;
    this.lastUpAt = performance.now();
    this.activePointerPetId = null;
    const scale = this.getCssToScreenScale();
    this.sendEvent({
      t: 'pointer-up',
      petId,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.clientX,
      screenY: e.clientY,
      buttons: 0,
      pointerId: 1,
      cssToScreenScale: scale,
      cancelled: false,
    });
  }

  handleClick(petId: string, e: MouseEvent): void {
    this.sendEvent({
      t: 'click',
      petId,
      x: e.clientX,
      y: e.clientY,
      button: e.button,
    });
  }

  handleContextMenu(petId: string, e: MouseEvent): void {
    e.preventDefault();
    const scale = this.getCssToScreenScale();
    this.sendEvent({
      t: 'context-menu',
      petId,
      clientX: e.clientX,
      clientY: e.clientY,
      screenX: e.clientX,
      screenY: e.clientY,
      cssToScreenScale: scale,
    });
  }

  private applyFont(font: StageFontSpec): void {
    this.rootEl.style.setProperty('--pet-font', font.family);
    if (font.file) {
      const face = new FontFace('WebviewPetCustomFont', `url("font/")`);
      face.load().then((loaded) => document.fonts.add(loaded)).catch(() => {});
    }
  }

  private repositionAllBubbles(): void {
    const { width: vw, height: vh } = this.getViewportSize();
    for (const node of this.pets.values()) {
      node.bubbleView.positionForPet(node.state.x, node.state.y, node.state.size, node.state.bubble, vw, vh);
    }
  }

  private playSound(src: string): void {
    if (!src) return;
    const now = Date.now();
    if (now - this.lastClickSoundAt < CLICK_SOUND_MS) return;
    this.lastClickSoundAt = now;
    try {
      if (!this.clickAudio || this.clickAudio.src !== src) {
        this.clickAudio = new Audio(src);
      }
      this.clickAudio.volume = CLICK_SOUND_VOLUME;
      this.clickAudio.currentTime = 0;
      this.clickAudio.play()?.catch(() => {});
    } catch {
      /* audio unavailable */
    }
  }

  dispose(): void {
    for (const node of this.pets.values()) node.dispose();
    this.pets.clear();
    this.menuView.close(false);
    void this.clickThroughMode;
    void (null as Facing | null);
  }
}
