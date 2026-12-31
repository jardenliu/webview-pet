/**
 * Renderer entrypoint: boots the declarative StageView and hooks
 * `window.__petViewDispatch__`.
 */
import { StageView } from './stage-view.js';
import type { ViewCommand } from '../types.js';

function boot(): void {
  const rootEl = document.getElementById('pet-stage-root');
  const menuLayerEl = document.getElementById('pet-menu-layer');
  if (!rootEl || !menuLayerEl) return;

  const view = new StageView(rootEl, menuLayerEl);
  window.__petViewDispatch__ = (cmd: ViewCommand) => {
    try {
      view.dispatch(cmd);
    } catch (err) {
      console.error('[webview-pet] view dispatch error', cmd, err);
    }
  };
  view.start();
  window.addEventListener('beforeunload', () => view.dispose());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
