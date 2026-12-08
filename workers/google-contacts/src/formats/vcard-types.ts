// The vCard types and properties Google's types are written as, for the writer and the reader.
import type { Kind } from "./types.ts";

// What the TYPE parameter says for each of Google's types; types not here are labelled instead.
export const VCARD_TYPES: ReadonlyMap<
  Kind,
  ReadonlyMap<string, readonly string[]>
> = new Map([
  [
    "address",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
    ]),
  ],
  [
    "chat",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
    ]),
  ],
  [
    "email",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
    ]),
  ],
  [
    "phone",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
      ["mobile", ["CELL"]],
      ["homeFax", ["HOME", "FAX"]],
      ["workFax", ["WORK", "FAX"]],
      ["otherFax", ["FAX"]],
      ["pager", ["PAGER"]],
      ["workMobile", ["WORK", "CELL"]],
      ["workPager", ["WORK", "PAGER"]],
      ["main", ["MAIN"]],
    ]),
  ],
  [
    "sip",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
      ["mobile", ["CELL"]],
    ]),
  ],
  [
    "website",
    new Map([
      ["home", ["HOME"]],
      ["work", ["WORK"]],
    ]),
  ],
]);

// Chat services with a property of their own, as Apple's and Google's vCards write them.
export const CHAT_PROPERTIES: ReadonlyMap<string, string> = new Map([
  ["aim", "X-AIM"],
  ["googleTalk", "X-GOOGLE-TALK"],
  ["icq", "X-ICQ"],
  ["jabber", "X-JABBER"],
  ["msn", "X-MSN"],
  ["qq", "X-QQ"],
  ["skype", "X-SKYPE"],
  ["yahoo", "X-YAHOO"],
]);
