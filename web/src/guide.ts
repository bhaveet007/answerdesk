import { useSyncExternalStore } from 'react';

export type GuideStep = 'draft' | 'source' | 'approve' | 'trick' | 'policy';
const KEY = 'answerdesk-guide';
interface State {
  done: GuideStep[];
  hidden: boolean;
}
const read = (): State => {
  try {
    return { done: [], hidden: false, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<State>) };
  } catch {
    return { done: [], hidden: false };
  }
};
let state = read();
const watchers = new Set<() => void>();
const set = (s: State) => {
  state = s;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // The guide simply starts over next time.
  }
  watchers.forEach((w) => w());
};
export const did = (step: GuideStep) => state.done.includes(step) || set({ ...state, done: [...state.done, step] });
export const hideGuide = (hidden: boolean) => set({ ...state, hidden });
export const restartGuide = () => set({ done: [], hidden: false });
export const useGuide = () => useSyncExternalStore((fn) => (watchers.add(fn), () => watchers.delete(fn)), () => state);
