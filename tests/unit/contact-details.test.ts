import { describe, expect, it } from "vitest";

import {
  contactWarning,
  detectContactDetails,
  hasContactDetails,
} from "@/lib/contactDetails";

/**
 * ADR-105 (Brief v3.0 §9): contact-detail detection. The V3-6 exit gate asks
 * for UK and international numbers, spaced-out digits and obfuscated emails,
 * "with an agreed false-positive rate". The rate here is zero on the benign
 * samples below; add to either list when a real message is misjudged.
 */

const PHONES = [
  "Call me on 07700 900123",
  "my mobile is 07700900123.",
  "ring 020 7946 0958 after six",
  "(0161) 496 0123 is the office",
  "+44 7700 900123",
  "+447700900123",
  "0044 7700 900123",
  "44 7700 900123 is quicker",
  "0 7 7 0 0 9 0 0 1 2 3",
  "07700-900-123",
  "07700.900.123",
  "it's oh seven seven double zero nine zero zero one two three",
  "zero seven seven zero zero nine zero zero one two three",
  "+1 (415) 555-0132",
  "+33 1 23 45 67 89",
  "+971 50 123 4567",
  "phone number: 01632 960123",
  "WhatsApp +44 (0)7700 900 123",
];

const EMAILS = [
  "email me at jo.bloggs@example.co.uk",
  "JO@EXAMPLE.COM",
  "jo (at) example (dot) com",
  "jo [at] example [dot] co [dot] uk",
  "jo at example dot com",
  "jo.bloggs at gmail.com",
  "jo1985 at hotmail . co . uk",
  "jo @ example . com",
  "jo{at}example.com",
];

const BENIGN = [
  "The asking price is £250,000 and the refurb budget is £45,000.",
  "We could offer 185000 if the roof is sound.",
  "Completion is planned for 12/03/2027 at 14:30.",
  "Viewing on 14 March 2027, 10.30 to 11.15.",
  "The postcode is LS6 2AB and the title number is WYK123456.",
  "Title number 0123456789 covers both plots.",
  "It is 1,250 sq ft over 3 floors; EPC rating D (62).",
  "Reference 20261215-0042 on the survey.",
  "Have a look at rightmove.co.uk for comparables.",
  "See you at 3.30 then. Dot the i's first.",
  "I looked at number 12 and number 14 on the same street.",
  "The lease has 125 years left; ground rent £250 a year.",
  "Invoice 100234567 was paid on 2026-12-01.",
  "Sold in 2019 for 142,500; in 2023 for 171,000.",
  "Budget: 12000 kitchen, 8500 bathroom, 22000 roof, 4000 contingency.",
  "The yield is 7.25% on 1 100 000 of capital.",
  "Flat 3, 221 Example Road, Leeds.",
  "£ 250 000 000 is far too much.",
  "one two three, testing",
  "I am at the property now.",
];

describe("contact-detail detection", () => {
  it.each(PHONES)("finds the phone number in %j", (text) => {
    expect(detectContactDetails(text).phones).toBeGreaterThan(0);
  });

  it.each(EMAILS)("finds the email address in %j", (text) => {
    expect(detectContactDetails(text).emails).toBeGreaterThan(0);
  });

  it.each(BENIGN)("stays quiet on %j", (text) => {
    expect(detectContactDetails(text)).toEqual({ phones: 0, emails: 0 });
  });

  it("counts both kinds and words the warning", () => {
    const found = detectContactDetails(
      "jo@example.com or 07700 900123, or 020 7946 0958",
    );
    expect(found).toEqual({ phones: 2, emails: 1 });
    expect(contactWarning(found)).toMatch(/a phone number and an email address/);
    expect(contactWarning({ phones: 1, emails: 0 })).toMatch(/a phone number\./);
    expect(contactWarning({ phones: 0, emails: 2 })).toMatch(/an email address\./);
    expect(contactWarning({ phones: 0, emails: 0 })).toBeNull();
    expect(hasContactDetails("nothing here")).toBe(false);
  });

  it("does not read digits inside an email address as a phone number", () => {
    expect(detectContactDetails("jo07700900123@example.com")).toEqual({
      phones: 0,
      emails: 1,
    });
  });
});
