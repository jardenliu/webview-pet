/**
 * Declarative multi-level cascading context menu renderer.
 * Anchored to the viewport (`position: fixed`) so parent menus never scroll,
 * automatically flips and avoids ancestor menus in corners, and reports open
 * rects to Host for accurate click-through pass-through.
 */
import { resolveMenuPosition, resolveSubmenuPosition } from '../core/math.js';
import type { InteractiveRect, LocalBounds, MenuNode } from '../types.js';

export interface MenuViewCallbacks {
  onMenuClick(petId: string, menuId: string): void;
  onMenuClosed(petId: string): void;
  onMenuRects(rects: InteractiveRect[]): void;
}

interface OpenSubmenuEntry {
  depth: number;
  parentEl: HTMLElement;
  subEl: HTMLElement;
  side: 'right' | 'left' | 'top' | 'bottom' | 'overlay';
  parentAnchorLeft: number;
}

export class MenuView {
  private readonly rootEl: HTMLElement;
  private readonly mainEl: HTMLElement;
  private readonly cb: MenuViewCallbacks;

  private openPetId: string | null = null;
  private anchorX = 4;
  private menuEl: HTMLElement | null = null;
  private openSubmenus: OpenSubmenuEntry[] = [];
  private bounds: LocalBounds = { left: 0, top: 0, right: 800, bottom: 600 };

  constructor(layerEl: HTMLElement, cb: MenuViewCallbacks) {
    this.rootEl = layerEl;
    this.cb = cb;
    this.mainEl = document.createElement('div');
    this.mainEl.className = 'pet-menu';
    this.rootEl.appendChild(this.mainEl);

    document.addEventListener('pointerdown', (e) => {
      if (!this.openPetId) return;
      const target = e.target as Node | null;
      if (target && this.containsNode(target)) return;
      this.close(true);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.openPetId) {
        this.close(true);
      }
    });
  }

  isOpen(): boolean {
    return this.openPetId !== null;
  }

  getOpenPetId(): string | null {
    return this.openPetId;
  }

  open(opts: {
    petId: string;
    x: number;
    y: number;
    items: MenuNode[];
    bounds: LocalBounds;
    fontFamily: string;
  }): void {
    if (opts.items.length === 0) {
      this.close(false);
      return;
    }
    this.closeAllSubmenus();
    this.openPetId = opts.petId;
    this.anchorX = opts.x;
    this.bounds = opts.bounds;
    this.mainEl.style.fontFamily = opts.fontFamily;
    this.mainEl.innerHTML = '';

    for (const node of opts.items) {
      this.mainEl.appendChild(this.renderNode(node, this.mainEl, 0));
    }
    this.mainEl.classList.add('is-open');
    this.placeMainAt(opts.x, opts.y);
    this.emitRects();
  }

  close(notifyHost: boolean): void {
    const petId = this.openPetId;
    if (!petId) return;
    this.openPetId = null;
    this.mainEl.classList.remove('is-open');
    this.mainEl.innerHTML = '';
    this.closeAllSubmenus();
    this.cb.onMenuRects([]);
    if (notifyHost) {
      this.cb.onMenuClosed(petId);
    }
  }

  private containsNode(node: Node): boolean {
    if (this.mainEl.contains(node)) return true;
    return this.openSubmenus.some((s) => s.subEl.contains(node));
  }

  private placeMainAt(x: number, y: number): void {
    this.mainEl.style.maxHeight = '';
    const rect = this.mainEl.getBoundingClientRect();
    const placed = resolveMenuPosition({
      x,
      y,
      menuW: rect.width,
      menuH: rect.height,
      bounds: this.bounds,
      pad: 6,
    });
    if (rect.height > placed.maxHeight) {
      this.mainEl.style.maxHeight = `${placed.maxHeight}px`;
    }
    this.anchorX = placed.x;
    this.mainEl.style.left = `${placed.x}px`;
    this.mainEl.style.top = `${placed.y}px`;
  }

  private closeSubmenusAfterDepth(depth: number): void {
    while (this.openSubmenus.length > 0 && this.openSubmenus[this.openSubmenus.length - 1]!.depth > depth) {
      const entry = this.openSubmenus.pop()!;
      entry.subEl.remove();
      entry.parentEl.style.left = `${entry.parentAnchorLeft}px`;
    }
  }

  private closeAllSubmenus(): void {
    while (this.openSubmenus.length > 0) {
      const entry = this.openSubmenus.pop()!;
      entry.subEl.remove();
      entry.parentEl.style.left = `${entry.parentAnchorLeft}px`;
    }
    for (const el of [...this.rootEl.querySelectorAll('.pet-submenu')]) el.remove();
  }

  private renderNode(node: MenuNode, container: HTMLElement, depth: number): HTMLElement {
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

    if (node.children && node.children.length > 0) {
      const chev = document.createElement('span');
      chev.className = 'chev';
      chev.textContent = '▸';
      el.appendChild(chev);

      el.addEventListener('mouseenter', () => {
        this.closeSubmenusAfterDepth(depth);
        const parentAnchorLeft =
          container === this.mainEl
            ? this.anchorX
            : parseFloat(container.style.left) || container.getBoundingClientRect().left;
        if (container === this.mainEl) {
          this.mainEl.style.left = `${this.anchorX}px`;
        }
        const cr = container.getBoundingClientRect();
        const ir = el.getBoundingClientRect();
        const subEl = document.createElement('div');
        subEl.className = 'pet-submenu is-open';
        for (const child of node.children!) {
          subEl.appendChild(this.renderNode(child, subEl, depth + 1));
        }
        this.rootEl.appendChild(subEl);
        subEl.style.maxHeight = '';
        const sr = subEl.getBoundingClientRect();

        const avoidRects: LocalBounds[] = [];
        if (depth > 0) {
          const mr = this.mainEl.getBoundingClientRect();
          avoidRects.push({ left: mr.left, top: mr.top, right: mr.right, bottom: mr.bottom });
        }
        for (const entry of this.openSubmenus) {
          if (entry.parentEl === container) continue;
          const er = entry.subEl.getBoundingClientRect();
          avoidRects.push({ left: er.left, top: er.top, right: er.right, bottom: er.bottom });
        }

        const placed = resolveSubmenuPosition({
          parentRect: { left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom },
          itemRect: { left: ir.left, top: ir.top, right: ir.right, bottom: ir.bottom },
          subW: sr.width,
          subH: sr.height,
          bounds: this.bounds,
          pad: 6,
          bridge: 2,
          avoidRects,
        });

        if (placed.adjustedParentX !== undefined) {
          container.style.left = `${placed.adjustedParentX}px`;
        }
        if (sr.height > placed.maxHeight) {
          subEl.style.maxHeight = `${placed.maxHeight}px`;
        }
        subEl.style.left = `${placed.x}px`;
        subEl.style.top = `${placed.y}px`;
        this.openSubmenus.push({
          depth: depth + 1,
          parentEl: container,
          subEl,
          side: placed.side,
          parentAnchorLeft,
        });
        this.emitRects();
      });
    } else {
      el.addEventListener('mouseenter', () => {
        const nextEntry = this.openSubmenus[depth];
        if (nextEntry && nextEntry.side !== 'top' && nextEntry.side !== 'bottom') {
          this.closeSubmenusAfterDepth(depth);
          this.emitRects();
        }
      });
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const petId = this.openPetId;
        if (petId && !node.id.startsWith('group:')) {
          this.cb.onMenuClick(petId, node.id);
        }
        this.close(false);
      });
    }
    return el;
  }

  private emitRects(): void {
    if (!this.openPetId) {
      this.cb.onMenuRects([]);
      return;
    }
    const rects: InteractiveRect[] = [];
    for (const el of [this.mainEl, ...this.openSubmenus.map((s) => s.subEl)]) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        rects.push({ x: r.x, y: r.y, width: r.width, height: r.height });
      }
    }
    this.cb.onMenuRects(rects);
  }
}
