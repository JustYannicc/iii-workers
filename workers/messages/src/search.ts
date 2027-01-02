// messages::search while the history is off: each backend's own search, joined newest first, as far
// as the caller may read. With the history on, the store answers (history.ts).
import { Effect } from "effect";
import type { Types } from "effect";

import { reader } from "./agents.ts";
import { ask } from "./backends.ts";
import type { SaysMissing } from "./backends.ts";
import type * as c from "./contracts.ts";
import { timeOr } from "./history.ts";
import { tag } from "./ids.ts";
import type { Message } from "./model.ts";
import { networkOfMessage } from "./networks.ts";
import type { SearchPage } from "./operations.ts";
import {
  askEach,
  leftOutOf,
  newestFirst,
  note,
  pageAcross,
  plan,
} from "./route.ts";
import type { Asked } from "./route.ts";

type Found = typeof SearchPage.Type & SaysMissing;

/** The messages a search gives unless it says how many. */
const SEARCH_LIMIT = 20;
/** How many times a search of one account looks further at most to fill a page. */
const SEARCH_ROUNDS = 10;
/** How much each of those looks through: the most a backend takes. */
const SEARCH_WINDOW = 100;

/**
 * A page of one account's search, for a caller that may not read them all. A backend may cut its
 * page from everything it has and then keep this account's messages of it, so a short page, or
 * one that says there is more, would tell that the rest was found on the others. The hub looks on
 * until the page is full and it knows whether this account has more, or SEARCH_ROUNDS is spent:
 * then the page says there may be more, and its cursor goes on from there. A look that finds more
 * than fits is asked again for what does, so nothing is found and dropped. A message found again,
 * by its own words after those of its edit, is given once, as it was found first.
 */
const filled = <E, R>(
  limit: number,
  from: { readonly cursor?: string },
  one: (page: {
    readonly cursor?: string;
    readonly limit: number;
  }) => Effect.Effect<Found, E, R>
) =>
  Effect.gen(function* filling() {
    const first = yield* one({ ...from, limit });
    const messages = [...first.messages];
    const silent = new Set(first.silent_networks);
    const unconnected = new Set(first.unconnected_networks);
    const fresh = (page: Found) =>
      page.messages.filter(
        ({ chat, id }) =>
          !messages.some((each) => each.id === id && each.chat === chat)
      );
    let cursor = first.has_more ? first.older : undefined;
    for (
      let round = 0;
      round < SEARCH_ROUNDS && cursor !== undefined;
      round += 1
    ) {
      const here = cursor;
      const room = limit - messages.length;
      const looked = yield* Effect.result(
        one({ cursor: here, limit: SEARCH_WINDOW }).pipe(
          Effect.flatMap((page) =>
            fresh(page).length > room && room > 0
              ? one({ cursor: here, limit: room })
              : Effect.succeed(page)
          )
        )
      );
      // A look that failed is asked again by the cursor; what was found before stands.
      if (looked._tag === "Failure") {
        break;
      }
      for (const network of looked.success.silent_networks ?? []) {
        silent.add(network);
      }
      for (const network of looked.success.unconnected_networks ?? []) {
        unconnected.add(network);
      }
      const more = fresh(looked.success);
      if (more.length > room) {
        break;
      }
      messages.push(...more);
      cursor = looked.success.has_more ? looked.success.older : undefined;
    }
    const page = {
      has_more: cursor !== undefined,
      messages,
      silent_networks: [...silent],
      unconnected_networks: [...unconnected],
    };
    return cursor === undefined ? page : { ...page, older: cursor };
  });

/**
 * The messages of a search the caller may read, and what could not be checked. A chat's network
 * is known from its account, which the backend listed; one on an account it did not list is asked
 * for, and its messages are left out when that is closed or cannot be told.
 */
const readableFound = (
  found: readonly {
    readonly asked: Asked;
    readonly messages: readonly Message[];
  }[],
  leftOut: Set<string>
) =>
  Effect.gen(function* choosing() {
    const { all, closed } = yield* reader;
    const every = found.flatMap(({ messages }) => messages);
    const missing = new Map<Asked, string>();
    if (all) {
      return { messages: every, missing };
    }
    const byChat = new Map(
      found.flatMap(({ asked, messages }) =>
        messages.map((message) => [message.chat, { asked, message }] as const)
      )
    );
    const open = new Set<string>();
    for (const [chat, { asked, message }] of byChat) {
      const network = yield* Effect.result(networkOfMessage(message));
      if (network._tag === "Failure") {
        missing.set(asked, network.failure.message);
      } else if (closed(network.success)) {
        leftOut.add(network.success);
      } else {
        open.add(chat);
      }
    }
    return { messages: every.filter(({ chat }) => open.has(chat)), missing };
  });

/** A time as a backend compares it with `sent_at`, as text: ISO 8601 in UTC, to the millisecond. */
const inUtc = (at: string) =>
  timeOr(at).pipe(Effect.map((ms) => new Date(ms).toISOString()));

/** messages::search through the backends' own search, newest first across them. */
export const searchBackends = (input: typeof c.search.input.Type) =>
  Effect.gen(function* searching() {
    const { all } = yield* reader;
    const planned = yield* plan(input, [input.chat, input.account]);
    const { leftOut, natives, own, rest } = planned;
    // The chat's id first when both are named; an account alone otherwise.
    const [chat, named] =
      input.chat === undefined ? [undefined, natives[0]] : natives;
    const times: Types.Mutable<Pick<typeof input, "after" | "before">> = {};
    if (input.after !== undefined) {
      times.after = yield* inUtc(input.after);
    }
    if (input.before !== undefined) {
      times.before = yield* inUtc(input.before);
    }
    const gathered = yield* askEach(planned, (asked) => {
      const account = asked.account ?? named;
      const one = (page: {
        readonly cursor?: string;
        readonly limit?: number;
      }) => {
        const words = { ...rest, ...times, ...page };
        const inAccount = account === undefined ? words : { ...words, account };
        return ask(
          asked.backend,
          (b) => b.search,
          chat === undefined ? inAccount : { ...inAccount, chat }
        );
      };
      return all || account === undefined || chat !== undefined
        ? one(own(asked.key))
        : filled(input.limit ?? SEARCH_LIMIT, own(asked.key), one);
    });
    const found = yield* readableFound(
      gathered.answers.map(({ answer, asked }) => ({
        asked,
        messages: answer.messages.map(tag(asked.backend).message),
      })),
      leftOut
    );
    const messages = found.messages.toSorted((a, b) =>
      newestFirst(a.sent_at, b.sent_at)
    );
    yield* note({
      backends: planned.asks.length,
      found: messages.length,
      history_off: true,
      words: input.query !== undefined,
    });
    const unread = [...found.missing].map(([asked, reason]) => ({
      asked,
      reason,
    }));
    return {
      messages,
      ...pageAcross(
        { ...gathered, missing: [...gathered.missing, ...unread] },
        planned
      ),
      ...leftOutOf(leftOut),
    };
  });
