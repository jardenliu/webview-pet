/**
 * Pure context-menu tree normalization and defensive cloning.
 */
import type { MenuItemSpec, MenuNode } from '../types.js';

export function cloneMenuItem(item: MenuItemSpec): MenuItemSpec {
  return {
    ...item,
    ...(item.children !== undefined ? { children: cloneMenuItems(item.children) } : {}),
  };
}

export function cloneMenuItems(items: readonly MenuItemSpec[]): MenuItemSpec[] {
  return items.map(cloneMenuItem);
}

/**
 * Convert caller-defined `MenuItemSpec[]` into renderer-ready `MenuNode[]`:
 * - Filters out items with `enabled: false`.
 * - Prunes submenu branches whose visible children are empty.
 * - Preserves explicit `'-'` separators and caller order.
 */
export function buildMenuNodeTree(items: readonly MenuItemSpec[]): MenuNode[] {
  const out: MenuNode[] = [];
  for (const item of items) {
    if (item.enabled === false) continue;
    const node: MenuNode = { id: item.id, label: item.label };
    if (item.group !== undefined) node.group = item.group;
    if (item.children !== undefined) {
      const kids = buildMenuNodeTree(item.children);
      if (kids.length === 0) continue;
      node.children = kids;
    }
    out.push(node);
  }
  return out;
}

/**
 * Normalize menu nodes for display:
 * - Collapses any `group` shared by 2+ items into one submenu (single-item groups render flat).
 * - Deduplicates adjacent separators and strips leading/trailing separators.
 */
export function normalizeMenuNodesForDisplay(nodes: readonly MenuNode[]): MenuNode[] {
  if (nodes.length === 0) return [];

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
      if (it.children !== undefined) {
        const kids = normalizeMenuNodesForDisplay(it.children);
        if (kids.length === 0) continue;
        raw.push({ ...it, children: kids });
      } else {
        raw.push({ ...it });
      }
      continue;
    }
    if (emittedGroups.has(g)) continue;
    emittedGroups.add(g);
    const list = (grouped.get(g) ?? [])
      .map((x) => {
        if (x.children !== undefined) {
          const kids = normalizeMenuNodesForDisplay(x.children);
          return kids.length > 0 ? { ...x, children: kids } : null;
        }
        return { ...x };
      })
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
