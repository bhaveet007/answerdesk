import { useSyncExternalStore, type MouseEvent } from 'react';

/** Set when the site is served from a subfolder; empty at the root of a domain. */
const base = import.meta.env.BASE_URL.replace(/\/$/, '');
const here = () => location.pathname.slice(base.length) + location.search;
const watchers = new Set<() => void>();
window.addEventListener('popstate', () => watchers.forEach((w) => w()));

export function go(path: string, replace = false) {
  if (path === here()) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', base + path);
  watchers.forEach((w) => w());
}
export function usePath(): string {
  return useSyncExternalStore((fn) => (watchers.add(fn), () => watchers.delete(fn)), here);
}
/** Props for a real link that navigates in place, and still opens in a new tab when asked. */
export function to(path: string) {
  return {
    href: base + path,
    onClick: (e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      go(path);
    },
  };
}
