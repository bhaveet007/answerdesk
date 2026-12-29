import type { Clock, Priority } from './types.ts';
import { HOUR } from './text.ts';

export const TARGETS: Record<Priority, number> = { urgent: 1 * HOUR, normal: 4 * HOUR, low: 24 * HOUR };

export interface ClockState {
  state: 'met' | 'missed' | 'paused' | 'ok' | 'soon' | 'late';
  dueAt: number | null;
  remainingMs: number;
}

export function startClock(at: number, priority: Priority): Clock {
  return { startedAt: at, targetMs: TARGETS[priority], pausedMs: 0 };
}

export function readClock(c: Clock, now: number): ClockState {
  const end = c.answeredAt ?? c.pausedAt ?? now;
  const used = end - c.startedAt - c.pausedMs;
  const remainingMs = c.targetMs - used;
  if (c.answeredAt !== undefined) return { state: remainingMs >= 0 ? 'met' : 'missed', dueAt: null, remainingMs };
  if (c.pausedAt !== undefined) return { state: 'paused', dueAt: null, remainingMs };
  const dueAt = c.startedAt + c.targetMs + c.pausedMs;
  return { state: remainingMs < 0 ? 'late' : remainingMs < c.targetMs * 0.25 ? 'soon' : 'ok', dueAt, remainingMs };
}

export function pauseClock(c: Clock, now: number): Clock {
  return c.pausedAt !== undefined || c.answeredAt !== undefined ? c : { ...c, pausedAt: now };
}

export function resumeClock(c: Clock, now: number): Clock {
  if (c.pausedAt === undefined) return c;
  const { pausedAt, ...rest } = c;
  return { ...rest, pausedMs: c.pausedMs + (now - pausedAt) };
}
