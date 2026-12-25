// Merge & fix suggestions: saved contacts that look like the same person, found from their email
// addresses, phone numbers and names, pair by pair.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { calledOf } from "./called.ts";
import { findDuplicates } from "./contracts/fix.ts";
import { CALLED_FIELDS, readEveryone } from "./people.ts";
import { personOf } from "./person.ts";
import type { GooglePerson } from "./person.ts";

type Because = "email" | "phone" | "name";

/**
 * A key held by more contacts than this is a shared address, a switchboard or a common name, not
 * one person: it joins nobody.
 */
const MOST_HOLDERS = 5;

/** What makes two contacts look like one person, each as a comparable key, once per contact. */
const keysOf = (person: GooglePerson): Map<string, Because> => {
  const keys = new Map<string, Because>();
  for (const each of person.emailAddresses ?? []) {
    if (each.value !== undefined) {
      keys.set(`email:${each.value.trim().toLowerCase()}`, "email");
    }
  }
  // The last nine digits, so +44 7700 900123 and 07700 900123 match.
  for (const each of person.phoneNumbers ?? []) {
    const digits = (each.value ?? "").replaceAll(/\D/gu, "");
    if (digits.length >= 7) {
      keys.set(`phone:${digits.slice(-9)}`, "phone");
    }
  }
  for (const each of person.names ?? []) {
    const name = (each.displayName ?? "")
      .trim()
      .toLowerCase()
      .replaceAll(/\s+/gu, " ");
    if (name.length >= 3) {
      keys.set(`name:${name}`, "name");
    }
  }
  return keys;
};

/** Union-find without recursion, so a long chain cannot overflow the stack. */
const unionFind = (size: number) => {
  const parent = Array.from({ length: size }, (_, index) => index);
  const root = (start: number) => {
    let top = start;
    while (parent[top] !== top) {
      top = parent[top] ?? top;
    }
    let at = start;
    while (parent[at] !== top) {
      const next = parent[at] ?? top;
      parent[at] = top;
      at = next;
    }
    return top;
  };
  const join = (a: number, b: number) => {
    parent[root(b)] = root(a);
  };
  return { join, root };
};

/** Every pair of contacts sharing a key, with what they share. */
const pairsOf = (people: readonly GooglePerson[]) => {
  const holders = new Map<string, { because: Because; who: number[] }>();
  for (const [index, person] of people.entries()) {
    for (const [key, because] of keysOf(person)) {
      const held = holders.get(key) ?? { because, who: [] };
      held.who.push(index);
      holders.set(key, held);
    }
  }
  const pairs = new Map<
    string,
    { a: number; b: number; because: Set<Because> }
  >();
  let ignored = 0;
  for (const { because, who } of holders.values()) {
    if (who.length > MOST_HOLDERS) {
      ignored += 1;
      continue;
    }
    for (const [at, a] of who.entries()) {
      for (const b of who.slice(at + 1)) {
        const pair = pairs.get(`${a}:${b}`) ?? { a, b, because: new Set() };
        pair.because.add(because);
        pairs.set(`${a}:${b}`, pair);
      }
    }
  }
  return { ignored, pairs: [...pairs.values()] };
};

/** Contacts joined by their pairs, as groups of two or more with each pair's reasons. */
const groupsOf = (people: readonly GooglePerson[]) => {
  const { ignored, pairs } = pairsOf(people);
  const sets = unionFind(people.length);
  for (const pair of pairs) {
    sets.join(pair.a, pair.b);
  }
  const name = (index: number) => people[index]?.resourceName ?? "";
  const byRoot = Map.groupBy(pairs, (pair) => sets.root(pair.a));
  const groups = [...byRoot.values()].map((joined) => {
    const members = [
      ...new Set(joined.flatMap((pair) => [pair.a, pair.b])),
    ].toSorted((a, b) => a - b);
    return {
      matches: joined.map((pair) => ({
        a: name(pair.a),
        b: name(pair.b),
        because: [...pair.because].toSorted(),
      })),
      names: members.map(
        // As a merge takes it, and is held to.
        (index) => {
          const person = people[index];
          return person === undefined ? null : calledOf(personOf(person));
        }
      ),
      resource_names: members.map(name),
    };
  });
  return { groups, ignored };
};

export const findDuplicatesLive = implement(findDuplicates, (input) =>
  Effect.gen(function* duplicates() {
    const log = yield* EvlogLogger;
    const { complete, people } = yield* readEveryone(
      input.account,
      input.most_contacts ?? 10_000,
      CALLED_FIELDS
    );
    const { groups, ignored } = groupsOf(people);
    log.set({
      duplicates: {
        complete,
        groups: groups.length,
        ignored_keys: ignored,
        read: people.length,
      },
    });
    return { complete, groups, ignored_keys: ignored, read: people.length };
  })
);
