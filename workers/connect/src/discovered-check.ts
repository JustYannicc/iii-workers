// A second look at what is copied out of a discovered service's answer (answer-kept.ts), which
// holds only fields its worker declared: a kept string that assigns a credential, could be JSON,
// or would decode further is blanked, that string alone; and an id the list read did not hold
// is found, so connect reads the list again before handing the answer back. Each walk follows
// only what was copied out, at most as deep as a declaration may go.
import * as Predicate from "effect/Predicate";

import type { Copy } from "./answer-kept.ts";
import type { Discovered } from "./contracts.ts";
import { TEXT_NAMES, WITHHELD, assignsCredential } from "./credential-text.ts";

/** What a service's answers are judged by: the field its items' ids are under, in lower case. */
export interface Judged {
  readonly idField: string;
}

/** The field a pointer ends in, which an answer names: clientIdentifier for /clientIdentifier. */
const fieldOf = (pointer: string): string =>
  pointer
    .slice(pointer.lastIndexOf("/") + 1)
    .replaceAll("~1", "/")
    .replaceAll("~0", "~");

export const judgedBy = (discovered: Discovered): Judged => ({
  idField: fieldOf(discovered.id).toLowerCase(),
});

/** Whether a part of a copy is a list: JSON's lists are its only arrays. */
const isList = (copy: Copy): copy is readonly Copy[] => Array.isArray(copy);

/** Characters without which a text can neither assign a value nor spell one through an escape. */
const MAY_ASSIGN = /[=:%&\\]/u;

/** Whether a string may be JSON itself: an object, a list, or a string written as JSON. */
const looksLikeJson = (text: string) => {
  const trimmed = text.trim();
  const first = trimmed.at(0);
  const last = trimmed.at(-1);
  return (
    trimmed.length >= 2 &&
    ((first === "{" && last === "}") ||
      (first === "[" && last === "]") ||
      (first === '"' && last === '"'))
  );
};

/** Whether a kept string may hold a credential: it assigns one, or could be JSON that does. */
const suspicious = (text: string) =>
  looksLikeJson(text) ||
  (MAY_ASSIGN.test(text) && assignsCredential(TEXT_NAMES, text));

/**
 * The copy with every kept string that may hold a credential blanked, that string alone: a
 * server named "token=…" shows as blanked, and the list it is in is still handed back.
 */
export const blankedSuspicious = (copy: Copy): Copy => {
  if (copy === null || Predicate.isBoolean(copy) || Predicate.isNumber(copy)) {
    return copy;
  }
  if (Predicate.isString(copy)) {
    return suspicious(copy) ? WITHHELD : copy;
  }
  if (isList(copy)) {
    return copy.map(blankedSuspicious);
  }
  const blanked: Record<string, Copy> = {};
  for (const [name, value] of Object.entries(copy)) {
    Object.defineProperty(blanked, name, {
      configurable: true,
      enumerable: true,
      value: blankedSuspicious(value),
      writable: true,
    });
  }
  return blanked;
};

/** Whether the copy names, under the items' id field, an item none of these ids is. */
export const namesUnknownItem = (
  judged: Judged,
  copy: Copy,
  ids: ReadonlySet<string>
): boolean => {
  if (
    copy === null ||
    Predicate.isBoolean(copy) ||
    Predicate.isNumber(copy) ||
    Predicate.isString(copy)
  ) {
    return false;
  }
  if (isList(copy)) {
    return copy.some((each) => namesUnknownItem(judged, each, ids));
  }
  return Object.entries(copy).some(
    ([name, value]) =>
      (name.toLowerCase() === judged.idField &&
        !(Predicate.isString(value) && ids.has(value))) ||
      namesUnknownItem(judged, value, ids)
  );
};
