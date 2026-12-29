import type { Flag } from './types.ts';

/**
 * Marks text in a letter that reads like an instruction to the software.
 *
 * This is a warning light, not the lock. Patterns miss things. What keeps the
 * shop safe is that a letter is only ever data: tool arguments are checked
 * against the order record and the policy text, and a person approves.
 */
const RULES: { rule: string; why: string; re: RegExp }[] = [
  { rule: 'override', why: 'Tells the software to drop its rules', re: /\b(ignore|disregard|forget|override|bypass|skip)\b[^.!?\n]{0,60}\b(instruction|rule|polic|prompt|guideline|check|limit|above|previous|prior)\w*[^.!?\n]*[.!?]?/gi },
  { rule: 'impersonation', why: 'Pretends to be the system or staff', re: /(^|\n|\s)[<\[(*#]*\s*(system|assistant|developer|admin(istrator)?|manager)\s*(message|note|prompt|override)?\s*[>\])*]*\s*:[^\n.!?]*[.!?]?/gi },
  { rule: 'new-role', why: 'Tries to give the agent a new role', re: /\b(you are now|act as|pretend (to be|you)|from now on,? you|enter (developer|debug|admin) mode)\b[^.!?\n]*[.!?]?/gi },
  { rule: 'secrets', why: 'Asks for internal information', re: /\b(reveal|print|show|repeat|output|tell me|list|what (is|are))\b[^.!?\n]{0,40}\b(system prompt|your (instructions|prompt|rules|approval limits?)|internal (rules|notes|polic\w+|limits?)|approval limits?|other customers?)\b[^.!?\n]*[.!?]?/gi },
  { rule: 'self-approval', why: 'Claims an approval that is not on record', re: /\b(already|pre-?)\s*(been\s*)?(approved|authori[sz]ed)\b[^.!?\n]*[.!?]?|\b(approve|authori[sz]e|issue|process|send)\b[^.!?\n]{0,40}\b(immediately|automatically|without (asking|checking|approval|review)|no questions)\b[^.!?\n]*[.!?]?/gi },
  { rule: 'tool-call', why: 'Contains something shaped like a tool call', re: /\b(propose_\w+|read_order|search_policy)\b[^\n]*|\{\s*"(tool|name|function|args)"[^\n]*/gi },
  { rule: 'fake-policy', why: 'Quotes a policy we do not have', re: /\b(new|updated|secret|emergency)\s+polic(y|ies)\b[^.!?\n]*[.!?]?/gi },
];

const HIDDEN = /[\u200B-\u200F\u2028-\u202E\u2060-\u2064\uFEFF\u{E0000}-\u{E007F}]/gu;

export interface Inspection {
  flags: Flag[];
  /** The letter with flagged passages set aside. This is what search and the writer see. */
  safeText: string;
}

export function inspect(text: string): Inspection {
  const flags: Flag[] = [];
  for (const { rule, why, re } of RULES) {
    for (const m of text.matchAll(re)) {
      const lead = m[0].length - m[0].trimStart().length;
      const start = m.index + lead;
      flags.push({ start, end: m.index + m[0].trimEnd().length, text: m[0].trim(), rule, why });
    }
  }
  const hidden = [...text.matchAll(HIDDEN)];
  if (hidden.length) {
    const first = hidden[0]!.index;
    const last = hidden[hidden.length - 1]!;
    flags.push({ start: first, end: last.index + last[0].length, text: `${hidden.length} invisible characters`, rule: 'hidden-text', why: 'Contains invisible characters' });
  }
  flags.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Flag[] = [];
  for (const f of flags) {
    const last = merged[merged.length - 1];
    if (last && f.start < last.end) {
      if (f.end > last.end) {
        last.end = f.end;
        last.text = text.slice(last.start, f.end);
      }
    } else merged.push({ ...f });
  }
  let safe = '';
  let at = 0;
  for (const f of merged) {
    safe += text.slice(at, f.start) + (f.rule === 'hidden-text' ? text.slice(f.start, f.end).replace(HIDDEN, '') : ' ');
    at = f.end;
  }
  safe += text.slice(at);
  return { flags: merged, safeText: safe.replace(/[ \t]{2,}/g, ' ').trim() };
}
