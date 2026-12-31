/**
 * Declarative speech bubble renderer with edge-aware viewport placement.
 */
import { computePetCanvasHeight } from '../core/math.js';
import type { BubbleViewModel } from '../types.js';

export class BubbleView {
  readonly el: HTMLElement;
  private currentKey = '';

  constructor(container: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'pet-bubble';
    container.appendChild(this.el);
  }

  render(model: BubbleViewModel | null): void {
    if (!model) {
      this.currentKey = '';
      this.el.classList.remove('is-on');
      this.el.innerHTML = '';
      return;
    }
    const key = `${model.text}|${model.image ?? ''}|${model.fontSize}|${model.fontFamily}`;
    if (key === this.currentKey && this.el.classList.contains('is-on')) return;
    this.currentKey = key;

    this.el.style.fontFamily = model.fontFamily;
    this.el.style.fontSize = `${model.fontSize}px`;
    this.el.innerHTML = '';

    const textEl = document.createElement('div');
    textEl.textContent = model.text;
    this.el.appendChild(textEl);

    if (model.image) {
      const img = document.createElement('img');
      img.className = 'bubble-img';
      img.src = model.image;
      img.addEventListener('error', () => img.remove());
      this.el.appendChild(img);
    }

    this.el.classList.add('is-on');
  }

  /**
   * Place the bubble relative to the pet inside the stage viewport, flipping
   * below when near the top edge or when room above is tight, and clamping
   * horizontally so it never clips off-screen.
   */
  positionForPet(
    petX: number,
    petY: number,
    petSize: number,
    model: BubbleViewModel | null,
    viewW: number,
    viewH: number,
  ): void {
    if (!model || !this.el.classList.contains('is-on')) return;
    const petH = computePetCanvasHeight(petSize);
    const maxW = Math.max(120, Math.round(petSize * model.maxWidthRatio));
    this.el.style.maxWidth = `${Math.min(maxW, Math.max(120, viewW - 16))}px`;

    const bubbleRect = this.el.getBoundingClientRect();
    const bw = bubbleRect.width || Math.min(maxW, 180);
    const bh = bubbleRect.height || Math.max(36, model.fontSize * 2.4);
    const gap = 8;
    const pad = 6;

    const petCenterX = petX + petSize / 2;
    const idealLeft = petCenterX - bw / 2;
    const clampedLeft = Math.max(pad, Math.min(idealLeft, Math.max(pad, viewW - bw - pad)));
    this.el.style.left = `${Math.round(clampedLeft - petX)}px`;

    const roomAbove = petY;
    const roomBelow = viewH - (petY + petH);
    const minFullAbove = bh + gap + 12;
    const minCompactAbove = bh * 0.65 + gap;

    let top: number;
    let compact = false;
    if (roomAbove >= minFullAbove) {
      top = petY - bh - gap;
    } else if (roomBelow >= bh + gap + pad) {
      top = petY + petH + gap;
    } else if (roomAbove >= minCompactAbove) {
      top = petY - bh * 0.65 - gap;
      compact = true;
    } else {
      top = Math.max(pad, Math.min(petY + petH + gap, viewH - bh - pad));
    }

    this.el.style.top = `${Math.round(top - petY)}px`;
    this.el.classList.toggle('is-compact', compact);
  }
}
