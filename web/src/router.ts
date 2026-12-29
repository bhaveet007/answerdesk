import { useSyncExternalStore, type MouseEvent } from 'react';

const watchers = new Set<() => void>();
window.addEventListener('popstate', () => watchers.forEach((w) => w()));

export function go(path: string, replace = false) {
  if (path === location.pathname + location.search) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  watchers.forEach((w) => w());
}
export function usePath(): string {
  return useSyncExternalStore((fn) => (watchers.add(fn), () => watchers.delete(fn)), () => location.pathname + location.search);
}
/** Props for a real link that navigates in place, and still opens in a new tab when asked. */
export function to(path: string) {
  return {
    href: path,
    onClick: (e: MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      go(path);
    },
  };
}
