/**
 * Contact-detail detection for chat (ADR-105; Brief v3.0 §9, Proposed).
 * Pure and shared: the chat window warns the sender before sending, and the
 * server logs what was sent. It never blocks a message.
 *
 * Tuned to stay quiet on ordinary property talk: prices, dates, times,
 * postcodes, reference numbers and website addresses are not contact
 * details. `tests/unit/contact-details.test.ts` holds the agreed samples.
 */

export type ContactFindings = { phones: number; emails: number };

const DIGIT_WORDS: Record<string, string> = {
  zero: "0",
  oh: "0",
  nought: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
};

/** "oh seven seven double zero ..." → digits, so spelled-out numbers count. */
function spellOutDigits(text: string): string {
  const word = Object.keys(DIGIT_WORDS).join("|");
  const run = new RegExp(
    `\\b(?:(?:double|triple)\\s+)?(?:${word})(?:[\\s,.-]+(?:(?:double|triple)\\s+)?(?:${word})){5,}\\b`,
    "gi",
  );
  return text.replace(run, (match) => {
    let out = "";
    let repeat = 1;
    for (const token of match.toLowerCase().split(/[\s,.-]+/)) {
      if (token === "double") repeat = 2;
      else if (token === "triple") repeat = 3;
      else {
        out += (DIGIT_WORDS[token] ?? "").repeat(repeat);
        repeat = 1;
      }
    }
    return ` ${out} `;
  });
}

/**
 * A run of digits with only phone-style separators between them (spaces,
 * dots, hyphens, brackets), optionally starting with "+". Commas, slashes
 * and colons end a run, which keeps prices, dates and times out.
 */
const PHONE_RUN = /(?<![\d£$€#/:.,-])\+?\(?\d(?:[\s().-]{0,3}\d){8,16}(?![\d/:]|[.,]\d)/g;

function isPhone(candidate: string, before: string): boolean {
  const international = candidate.trim().startsWith("+");
  const digits = candidate.replace(/\D/g, "");
  // Money and references: "£ 250 000", "ref 0123456789", "account 12345678".
  // "Phone number" still counts: only money and record words rule one out.
  if (
    /(?:£|\$|€|gbp|ref(?:erence)?\.?|account|sort code|title|invoice|order|case)(?:\s+(?:number|no\.?))?\s*:?\s*$/i.test(
      before,
    )
  ) {
    return false;
  }
  if (international) return digits.length >= 9 && digits.length <= 15;
  if (digits.startsWith("00")) return digits.length >= 11 && digits.length <= 17;
  // UK national numbers: 0 then 9 or 10 digits (01, 02, 03, 07, 08).
  if (/^0[12378]/.test(digits)) return digits.length === 10 || digits.length === 11;
  // "44 7700 900123" without the plus.
  if (/^44[1237]/.test(digits)) return digits.length === 12;
  return false;
}

const AT = String.raw`(?:@|\(\s*at\s*\)|\[\s*at\s*\]|\{\s*at\s*\}|<\s*at\s*>)`;
const DOT = String.raw`(?:\.|\(\s*dot\s*\)|\[\s*dot\s*\]|\{\s*dot\s*\}|\s+dot\s+)`;
const LABEL = String.raw`[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?`;

/** name@domain.tld, and bracketed forms such as name (at) domain (dot) com. */
const EMAIL = new RegExp(
  String.raw`[a-z0-9][a-z0-9._%+-]{0,63}\s*${AT}\s*${LABEL}(?:\s*${DOT}\s*${LABEL})+`,
  "gi",
);

/** "name at domain dot com": the plain words, both spelled out. */
const EMAIL_WORDS = new RegExp(
  String.raw`\b[a-z0-9][a-z0-9._%+-]{0,63}\s+at\s+${LABEL}(?:\s+dot\s+${LABEL})+\b`,
  "gi",
);

/**
 * "name at gmail.com": plain "at" with a real dot counts only for mailbox
 * providers, so "look at rightmove.co.uk" stays quiet.
 */
const MAILBOXES =
  "gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|aol|proton|protonmail|pm|btinternet|btopenworld|sky|virginmedia|talktalk|gmx|zoho|fastmail";
const EMAIL_MAILBOX = new RegExp(
  String.raw`\b[a-z0-9][a-z0-9._%+-]{0,63}\s+at\s+(?:${MAILBOXES})\s*\.\s*(?:com|co\s*\.\s*uk|net|org|me|uk)\b`,
  "gi",
);

export function detectContactDetails(raw: string): ContactFindings {
  const text = raw.normalize("NFKC");

  const emailSpans: [number, number][] = [];
  for (const pattern of [EMAIL, EMAIL_WORDS, EMAIL_MAILBOX]) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!emailSpans.some(([s, e]) => start < e && end > s))
        emailSpans.push([start, end]);
    }
  }

  // Emails may hold digits ("jo1985@..."): look for phones in the rest.
  let rest = text;
  for (const [start, end] of emailSpans) {
    rest = rest.slice(0, start) + " ".repeat(end - start) + rest.slice(end);
  }
  rest = spellOutDigits(rest);
  let phones = 0;
  for (const match of rest.matchAll(PHONE_RUN)) {
    if (isPhone(match[0], rest.slice(Math.max(0, match.index - 24), match.index))) {
      phones += 1;
    }
  }
  return { phones, emails: emailSpans.length };
}

export function hasContactDetails(text: string): boolean {
  const found = detectContactDetails(text);
  return found.phones + found.emails > 0;
}

/** The sentence shown to the sender before a flagged message goes. */
export function contactWarning(found: ContactFindings): string | null {
  if (found.phones + found.emails === 0) return null;
  const what =
    found.phones > 0 && found.emails > 0
      ? "a phone number and an email address"
      : found.phones > 0
        ? "a phone number"
        : "an email address";
  return `This message looks like it contains ${what}. PropLink members keep contact inside the platform: use chat, or book a call here.`;
}
