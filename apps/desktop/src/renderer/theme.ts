import type { Theme } from './types';

const DARK_QUERY = '(prefers-color-scheme: dark)';
let stopFollowingSystem: (() => void) | null = null;

function setDocumentTheme(dark: boolean): void {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

/**
 * Applies the theme to `<html data-theme>` (see global.css). `system` follows
 * the OS setting and keeps tracking it until another theme is applied.
 */
export function applyTheme(theme: Theme): void {
  stopFollowingSystem?.();
  stopFollowingSystem = null;

  if (theme !== 'system') {
    setDocumentTheme(theme === 'dark');
    return;
  }

  const media = window.matchMedia(DARK_QUERY);
  const update = () => setDocumentTheme(media.matches);
  update();
  media.addEventListener('change', update);
  stopFollowingSystem = () => media.removeEventListener('change', update);
}
