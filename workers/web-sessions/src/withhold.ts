// What comes back: no credential of the session, whatever the site's answer carries.
import type { Schema } from "effect";

import { WITHHELD, withholdMinted } from "./credentials.ts";
import type { Saved } from "./store.ts";

/** Every string of 12 characters or more inside a JSON value. */
const longLeaves = (raw: string): string[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      out.push(v);
    } else if (Array.isArray(v)) {
      for (const x of v) {
        walk(x);
      }
    } else if (v !== null && typeof v === "object") {
      for (const x of Object.values(v)) {
        walk(x);
      }
    }
  };
  walk(parsed);
  return out;
};

const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** What a session holds that must never come back: values, their decoded forms, JSON fields. */
const secretsOf = (saved: Saved): string[] => [
  ...saved.cookies.flatMap((c) => [c.value, decoded(c.value)]),
  ...[
    ...Object.values(saved.storage),
    ...Object.values(saved.session_storage ?? {}),
  ]
    .flatMap((entries) => Object.values(entries))
    .flatMap((v) => [v, decoded(v), ...longLeaves(v)]),
];

/** Whether a value reads like a credential rather than like text. */
const looksSecret = (value: string): boolean =>
  value.length >= 12 &&
  !/\s/u.test(value) &&
  !value.includes("://") &&
  !value.includes("@") &&
  // A date or a time stored beside a token is not one.
  !/^\d{4}-\d{2}-\d{2}/u.test(value) &&
  /\d/u.test(value) &&
  /[A-Za-z]/u.test(value);

/** A value and, for one written "Scheme credential" (Bearer x), the credential alone. */
const parts = (value: string): string[] => [
  value,
  ...value.split(/\s+/u).slice(1),
];

/**
 * Blanks any cookie or storage value of the session that shows up in a result, the way connect
 * blanks a credential a service echoes: whole values, their URL-decoded forms, and the strings
 * inside a value that holds JSON (where apps keep their tokens). Pass the session as it was
 * before and after the call: a renewal or a rotated cookie is withheld too. Only values that
 * look like credentials count: 12 characters or more, letters and digits, no space, not an
 * address or an email. A stored time zone, base address or the person's own email is ordinary
 * text, and blanking it would blank every result that mentions it.
 */
export const withhold = (
  sessions: readonly Saved[],
  value: Schema.Json,
  also: readonly string[] = []
): Schema.Json => {
  // What the session holds is judged by how it looks; the tokens a call sent are credentials as
  // they are, whatever they look like.
  const secrets = [
    ...new Set([
      ...sessions.flatMap(secretsOf).flatMap(parts).filter(looksSecret),
      ...also.flatMap(parts).filter((s) => s.length >= 6),
    ]),
  ];
  // What the site handed out (a token, a CSRF value, a magic link) goes in any case.
  if (secrets.length === 0) {
    return withholdMinted(value);
  }
  const scrub = (v: Schema.Json): Schema.Json => {
    if (typeof v === "string") {
      return secrets.some((s) => v.includes(s)) ? WITHHELD : v;
    }
    if (Array.isArray(v)) {
      return v.map(scrub);
    }
    if (v !== null && typeof v === "object") {
      // Keys too: an answer that keys a map by session id would carry it in the key.
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [
          secrets.some((s) => k.includes(s)) ? WITHHELD : k,
          scrub(x),
        ])
      );
    }
    return v;
  };
  return withholdMinted(scrub(value));
};
