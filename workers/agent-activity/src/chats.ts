// The agents' chats in a stretch of time: how each one stood at the end of it, from the noted turns,
// with the title and agent iii's chat list gives now. Sub-agents and side chats are left out.
import { Effect, Option, Schema } from "effect";
import { call } from "iii-effect";

import { within } from "./contracts.ts";
import type { Contribution, Coverage, Item, Window } from "./contracts.ts";
import { sessions } from "./stock.ts";
import type { Session } from "./stock.ts";
import { noted, partOf } from "./turns.ts";

const PAGE = 200;
const PAGES = 5;
const TITLE = 200;

const pageOf = (cursor: string | undefined) =>
  call(
    sessions,
    {
      limit: PAGE,
      kinds: ["user", "automation"],
      order: "updated_desc",
      roots: true,
      side_chats: false,
      ...(cursor !== undefined && { cursor }),
    },
    { timeout: "5 seconds" }
  );

/** iii's main chats that changed since the window began, and whether that is all of them. */
const recent = (window: Window) =>
  Effect.gen(function* recentChats() {
    const found = new Map<string, Session>();
    let cursor: string | undefined;
    for (let page = 0; page < PAGES; page += 1) {
      const answer = yield* pageOf(cursor);
      for (const row of answer.sessions) {
        found.set(row.session_id, row);
      }
      cursor = answer.next_cursor;
      const oldest = answer.sessions.at(-1)?.updated_at ?? 0;
      if (cursor === undefined || oldest < window.from) {
        if (page > 0) {
          // A chat that changed while the pages were read moved to the top, past the cursor.
          const top = yield* pageOf(undefined);
          for (const row of top.sessions) {
            found.set(row.session_id, row);
          }
        }
        return { found, isCut: false };
      }
    }
    return { found, isCut: true };
  });

/** Where chats from before iii's own field name their agent. */
const earlierAgent = Schema.decodeUnknownOption(
  Schema.Struct({ agent: Schema.NonEmptyString })
);

const named = (chat: Session): Pick<Item, "agent" | "title"> => ({
  title: chat.title.slice(0, TITLE),
  agent:
    chat.harness ??
    Option.match(earlierAgent(chat.metadata), {
      onNone: () => "iii",
      onSome: ({ agent }) => agent,
    }),
});

const latestOf = (chat: Session): Item["outcome"] | undefined => {
  switch (chat.status) {
    case "idle": {
      return undefined;
    }
    case "working": {
      return "running";
    }
    case "error": {
      return "failed";
    }
    case "done": {
      if (chat.status_reason === undefined) {
        return "finished";
      }
      if (chat.status_reason === "awaiting answer") {
        return "asked";
      }
      return chat.status_reason === "stopped" ? "stopped" : "unknown";
    }
    default: {
      return "unknown";
    }
  }
};

const partial = (reason: Coverage["reason"]): Coverage => ({
  source: "chats",
  status: "partial",
  reason,
});

const coverageOf = (
  notes: Effect.Success<ReturnType<typeof noted>> | undefined,
  isListCut: boolean
): Coverage => {
  if (notes === undefined) {
    return partial("snapshot_only");
  }
  if (notes.isBefore || notes.gaps.length > 0) {
    return {
      ...partial(notes.isBefore ? "not_recorded_yet" : "interrupted"),
      ...(notes.gaps.length > 0 && {
        gaps: notes.gaps.map((gap) => ({
          from: new Date(gap.from).toISOString(),
          to: new Date(gap.to).toISOString(),
        })),
      }),
    };
  }
  if (notes.isCut) {
    return partial("row_limit");
  }
  return isListCut
    ? partial("page_limit")
    : { source: "chats", status: "complete", reason: "recorded" };
};

export const chats = (window: Window) =>
  Effect.gen(function* chatsOf() {
    // The list after the notes: a chat that begins in between is then in it.
    const read = yield* Effect.result(noted(window));
    const listed = yield* Effect.result(recent(window));
    if (listed._tag === "Failure") {
      // Only iii's list tells a chat from a sub-agent of another harness, so none is named without it.
      const away: Contribution = {
        items: [],
        coverage: { source: "chats", status: "unknown", reason: "unavailable" },
      };
      return away;
    }
    const { found, isCut } = listed.success;
    const notes = read._tag === "Success" ? read.success : undefined;
    const coverage = coverageOf(notes, isCut);
    const byChat = Map.groupBy(notes?.rows ?? [], (row) => row.session_id);
    const items: Item[] = [];
    for (const [session_id, chat] of found) {
      const part = partOf(byChat.get(session_id) ?? [], window);
      if (part !== undefined) {
        const { turn_id, ...rest } = part;
        items.push({
          source: "chats",
          id: `chat/${session_id}`,
          kind: "chat",
          ...rest,
          ...named(chat),
          evidence: {
            function_id:
              rest.outcome === "running"
                ? "harness::on-turn-started"
                : "harness::on-turn-completed",
            session_id,
            turn_id,
          },
        });
        continue;
      }
      const outcome = latestOf(chat);
      // Where everything was noted, a chat without a note only changed, by a new title say.
      if (
        coverage.status !== "complete" &&
        outcome !== undefined &&
        within(window, chat.updated_at)
      ) {
        items.push({
          source: "chats",
          id: `chat/${session_id}`,
          at: chat.updated_at,
          kind: "chat",
          outcome,
          ...named(chat),
          evidence: { function_id: "session::list", session_id },
        });
      }
    }
    const contribution: Contribution = { items, coverage };
    return contribution;
  });
