/** Text handling shared by both search methods, the grounding check and the writer. */
import { isDefault, region } from './region.ts';

const own = region.symbol.trim().replace(/\$/g, '\\$');
/** An amount in the shop's currency. The first group is the number. */
export const AMOUNT = `${own}\\s?([\\d,]+(?:\\.\\d+)?)`;

const named = (name: string) => (/^(United|Netherlands|Philippines|Bahamas|Gambia|Maldives|Seychelles|Comoros|Isle|DR |British|U\.S\.|Central|Dominican|Vatican|Caribbean)|Islands$|Territories$/.test(name) ? `the ${name}` : name);
/** The shop with its article, as in "in the United Kingdom" or "in India". */
export const HOME = named(region.name);

/** Sample text is written for a British shop. This moves its prices and its home country to the visitor's. */
export function localize(text: string): string {
  if (isDefault) return text;
  return text
    .replace(/£([\d,]+(?:\.\d+)?)/g, (_, n: string) => {
      const v = Number(n.replace(/,/g, '')) * region.scale;
      return region.symbol + v.toLocaleString('en-GB', Number.isInteger(v) ? {} : { minimumFractionDigits: 2 });
    })
    .replace('a three-pin plug', 'a plug that fits the sockets there')
    .replace(/(the )?(United Kingdom|UK\b|United States|Australia|Canada|Norway|Switzerland)/g, (whole, the: string | undefined, name: string) =>
      name === 'United Kingdom' || name === 'UK' ? (the ? HOME : region.name) : name === region.name ? 'the United Kingdom' : whole,
    );
}

const STOP = new Set(
  ('a an and are as at be been but by can could did do does for from had has have he her him his how i if in into is it its me my of on or our ' +
    'please she so that the their them then there these they this to us was we were what when where which who will with would you your ' +
    'am any just about also get got hi hello dear thanks thank regards like want need know tell ask wondering possible much many some very really ' +
    "i'm i've i'd it's don't didn't doesn't can't won't isn't im ive id dont didnt doesnt cant wont isnt than still been being because something anything someone long happen happens").split(' '),
);

/** A small suffix stripper. Deliberately conservative: a missed match costs less than a false one. */
export function stem(word: string): string {
  let w = word;
  if (w.length <= 3) return w;
  if (w.endsWith("'s")) w = w.slice(0, -2);
  if (w.endsWith('ies') && w.length > 4) w = w.slice(0, -3) + 'y';
  else if (/(ss|x|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  const strip = (suffix: string, min: number) => {
    if (w.endsWith(suffix) && w.length - suffix.length >= min) {
      w = w.slice(0, -suffix.length);
      if (/([bdgklmnprt])\1$/.test(w) && !/(ll|ss)$/.test(w)) w = w.slice(0, -1);
      return true;
    }
    return false;
  };
  if (!strip('ing', 3) && !strip('ed', 3)) strip('er', 5);
  strip('ment', 4);
  if (w.endsWith('e') && w.length > 4) w = w.slice(0, -1);
  if (w.endsWith('y') && w.length > 4) w = w.slice(0, -1) + 'i';
  return w;
}

export function words(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .match(/[£$€₹¥₩₺₪₦฿₱৳₵₫₴₽₸]?\d+(?:[.,]\d+)*|[a-z]+(?:'[a-z]+)?/g) ?? []
  );
}

export function terms(text: string): string[] {
  const out: string[] = [];
  for (const w of words(text)) if (!STOP.has(w)) out.push(stem(w));
  return out;
}

/**
 * Hand-written shop thesaurus. Each group shares one concept tag, so "money back"
 * and "refund" meet. It is a list a person maintains, not a learned model.
 */
const CONCEPTS: Record<string, string[]> = {
  refund: ['refund', 'money back', 'reimburse', 'reimbursement', 'my money', 'credited', 'repay'],
  return: ['return', 'send back', 'sending back', 'give back', 'take back', 'bring back', 'changed my mind', 'change of mind', 'unwanted', 'send it back', 'send them back'],
  broken: ['damaged', 'broken', 'cracked', 'chipped', 'smashed', 'shattered', 'faulty', 'defective', 'in pieces', 'snapped', 'dented', 'leaking', 'leaks', 'stopped working', 'not working', 'flickers', 'flickering'],
  lost: ['lost', 'missing', 'never arrived', 'not arrived', "hasn't arrived", "hasn't turned up", 'never turned up', 'never came', 'disappeared', 'no sign of', 'nothing has come', 'where is my', "where's my"],
  delivery: ['delivery', 'deliver', 'delivered', 'shipping', 'postage', 'courier', 'arrive', 'shipped', 'post'],
  parcel: ['parcel', 'package', 'packet', 'box', 'order'],
  duration: ['how long', 'how many days', 'how soon', 'when will', 'time limit', 'deadline', 'too late', 'within', 'working days'],
  cost: ['cost', 'price', 'fee', 'charge', 'how much', 'pay', 'free'],
  address: ['address', 'moved house', 'moving house', 'wrong house', 'different house', 'deliver it to', 'new flat', 'postcode'],
  cancel: ['cancel', 'cancellation', 'call off', 'stop the order', "don't want it anymore"],
  abroad: ['abroad', 'international', 'overseas', 'outside the uk', `outside ${HOME.toLowerCase()}`, 'europe', 'germany', 'france', 'canada', 'australia', 'america', 'another country'].filter((c) => c !== (region.code === 'US' ? 'america' : region.name.toLowerCase())),
  customs: ['customs', 'import', 'duty', 'duties', 'taxes'],
  warranty: ['warranty', 'guarantee', 'guaranteed', 'covered', 'cover'],
  gift: ['gift card', 'voucher', 'gift voucher'],
  discount: ['discount', 'promo', 'promotion', 'code', 'coupon', 'offer'],
  clean: ['clean', 'cleaning', 'wash', 'washing', 'dishwasher', 'descale', 'limescale', 'scrub', 'soap', 'get rid of limescale', 'remove limescale'],
  personalised: ['personalised', 'personalized', 'engraved', 'monogrammed', 'initials', 'custom made'],
  data: ['personal data', 'my data', 'my details', 'privacy', 'delete my account', 'close my account', 'information you hold', 'my information', 'sell my'],
  photo: ['photo', 'photograph', 'picture', 'image'],
  exchange: ['exchange', 'swap', 'different colour', 'different size'],
  replace: ['replace', 'replacement', 'new one', 'another one'],
  account: ['account', 'password', 'sign in', 'log in', 'login'],
  gone: ['expire', 'expiry', 'run out', 'valid', 'use by'],
  bulb: ['bulb', 'lamp', 'light', 'lighting'],
  weekend: ['weekend', 'saturday', 'sunday', 'bank holiday'],
  out: ['nobody home', 'nobody is home', 'not at home', 'not home', 'if you are out', 'at work', 'am out', 'if i am out', 'nobody is in'],
  neighbour: ['neighbour', 'neighbor', 'safe place', 'next door'],
};

const CONCEPT_LIST: { tag: string; stems: string[] }[] = Object.entries(CONCEPTS).flatMap(([tag, phrases]) =>
  phrases.map((p) => ({ tag: `~${tag}`, stems: words(p).map(stem) })),
);

const CONCEPT_BY_FIRST = new Map<string, { tag: string; stems: string[] }[]>();
for (const c of CONCEPT_LIST) {
  const first = c.stems[0]!;
  const list = CONCEPT_BY_FIRST.get(first);
  if (list) list.push(c);
  else CONCEPT_BY_FIRST.set(first, [c]);
}

/** Concept tags found in the text, e.g. "~refund". */
export function concepts(text: string): string[] {
  const all = words(text).map(stem);
  const found = new Set<string>();
  for (let i = 0; i < all.length; i++) {
    for (const c of CONCEPT_BY_FIRST.get(all[i]!) ?? []) {
      if (c.stems.every((s, j) => all[i + j] === s)) found.add(c.tag);
    }
  }
  return [...found];
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\r/g, '')
    .split(/\n+/)
    .flatMap((p) => p.split(/(?<=[.!?])\s+(?=[A-Z0-9£$€₹¥₩₺₪₦฿₱৳₫₴₽₸"'“(])/))
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Numbers that carry a claim: "£4.95", "30", "14". */
export function figures(text: string): string[] {
  return (text.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, '').replace(/\.00$/, ''));
}

export function money(pence: number): string {
  return region.symbol + (pence / 100).toLocaleString('en-GB', { minimumFractionDigits: region.digits, maximumFractionDigits: region.digits });
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function day(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const MINUTE = 60_000;

export function daysBetween(from: number, to: number): number {
  return Math.floor((to - from) / DAY);
}

/** Whole working days (Monday to Friday, UTC) after `from`, up to and including `to`. */
export function workingDaysBetween(from: number, to: number): number {
  let count = 0;
  let t = Math.floor(from / DAY) + 1;
  const end = Math.floor(to / DAY);
  for (; t <= end; t++) {
    const dow = (t + 4) % 7; // 1 January 1970 was a Thursday
    if (dow !== 0 && dow !== 6) count++;
  }
  return count;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
