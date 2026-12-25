// The one way a page or a blog post is read. Confluence gives what is published at the plain
// address; a draft never published, something archived and something in the trash it finds only when
// asked for by that. A page that is out has an open draft beside it, so what is published comes first
// and a line never takes the one for the other.
import { Effect } from "effect";

import type { Fails } from "./names/reads.ts";

export type State = Readonly<Record<string, string>>;

/** The open draft: the only text of a page never published, or the one beside what is out. */
export const DRAFT = { "get-draft": "true" } as const;
export const TRASHED = { status: "trashed" } as const;
/** Where else each can be; Atlassian archives pages only, and a post has no such status to ask for. */
const ELSEWHERE = {
  blogposts: [DRAFT, TRASHED],
  pages: [DRAFT, { status: "archived" }, TRASHED],
} satisfies Readonly<Record<string, readonly State[]>>;
export type WrittenPlace = keyof typeof ELSEWHERE;

const NOT_FOUND = 404;

/** `read`, and `instead` where there is none, a 404. */
export const ifNone = <A, B, R, S>(
  read: Effect.Effect<A, Fails, R>,
  instead: () => Effect.Effect<B, Fails, S>
): Effect.Effect<A | B, Fails, R | S> =>
  read.pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      refused.status === NOT_FOUND ? instead() : Effect.fail(refused)
    )
  );

/** What `ask` reads, wherever the page or post is; 404 when it is nowhere. */
export const wherever = <A, R>(
  place: WrittenPlace,
  ask: (state: State) => Effect.Effect<A, Fails, R>
): Effect.Effect<A, Fails, R> => {
  let found = ask({});
  for (const state of ELSEWHERE[place]) {
    found = ifNone(found, () => ask(state));
  }
  return found;
};
