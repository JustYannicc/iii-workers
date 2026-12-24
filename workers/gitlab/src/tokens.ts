// Credentials GitLab puts inside a text rather than in a field of its own, blanked wherever they
// stand in an answer: a token by its prefix, a token in an address (an RSS feed's, a calendar's), and
// the address that opens issues by mail as the account. Connect withholds the fields that hold one
// (service.ts). Pure.
import * as Predicate from "effect/Predicate";

import type { Json } from "./json.ts";
import { isFields } from "./json.ts";

const BLANK = "[withheld]";

/** Every prefix GitLab gives a token (docs.gitlab.com/security/tokens/#token-prefixes). */
const PREFIXED =
  /\bgl(?:pat|oas|dt|rt|rtr|cbt|jsrt|ptt|ft|imt|agent|wt|soat|ffct|hcat)-[\w.-]+|\bGR1348941[\w-]+/gu;
/** A token as a parameter of an address: everything up to the next one. */
const IN_ADDRESS =
  /(?<name>\b(?:feed|rss|private|access|job|incoming_email|static_object)_token=)[^&\s"'<>#)\]]+/giu;
/** `…+group-project-42-<token>-issue@…`: whoever has it opens issues as the account. */
const MAIL_IN =
  /[\w.%+-]+-\d+-[\w-]{20,}-(?:issue|merge-request)(?:-\d+)?@[\w.-]+/gu;

export const blankedText = (text: string) =>
  text
    .replaceAll(MAIL_IN, BLANK)
    .replaceAll(IN_ADDRESS, `$<name>${BLANK}`)
    .replaceAll(PREFIXED, BLANK);

/** An answer with every such token blanked, at any depth, keys too. */
export const blanked = (value: Json): Json => {
  if (Predicate.isString(value)) {
    return blankedText(value);
  }
  if (Array.isArray(value)) {
    return value.map(blanked);
  }
  return isFields(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, inner]) => [
          blankedText(key),
          blanked(inner),
        ])
      )
    : value;
};
