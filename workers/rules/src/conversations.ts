// The conversations agents' calls come from, read from iii's session manager and kept in memory:
// each question reads on from where the last one stopped. What a conversation says stays here; the
// rules answer only whether a call may run.
import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { call, CallFailed, defineFunction, functionMatches } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { Consent } from "./consent.ts";
import { Ledger } from "./ledger.ts";
import type { Conversation } from "./made-up.ts";
import { functionInfo, ReadOnlyMarks } from "./marks.ts";
import { calledIn, EntrySchema, Transcript } from "./transcript.ts";
import type { Entry, Reading } from "./transcript.ts";

export const sessionMessages = defineFunction({
  description: "One conversation's messages, oldest first.",
  id: "session::messages",
  input: Schema.Struct({
    after_entry_id: Schema.optionalKey(Schema.String),
    cursor: Schema.optionalKey(Schema.String),
    include_image_data: Schema.Boolean,
    limit: Schema.Int,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    messages: Schema.Array(EntrySchema),
    next_cursor: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});

export const sessionGet = defineFunction({
  description: "One conversation's metadata; null when there is none.",
  id: "session::get",
  input: Schema.Struct({ session_id: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({
      meta: Schema.Struct({
        /** Whom it is for: `user`, unless an automation or a test runs it. */
        kind: Schema.optional(Schema.NullOr(Schema.String)),
        metadata: Schema.optional(
          Schema.NullOr(Schema.Record(Schema.String, Schema.Json))
        ),
      }),
    })
  ),
});

const isText = Schema.is(Schema.String);

/** Each names the conversation that started this one, whose agent wrote its first message. */
const PARENTS = ["parent_session_id", "side_chat_of"];
const parentOf = (metadata: Readonly<Record<string, Schema.Json>>) => {
  let parent: string | undefined;
  for (const each of PARENTS) {
    const named = metadata[each];
    if (parent === undefined && isText(named) && named !== "") {
      parent = named;
    }
  }
  return parent;
};
/** Chats started by chats started by chats: more than anybody builds. */
const DEEPEST = 8;

/** Entries per page: the session manager's own ceiling. */
const PAGE = 500;
/** Conversations kept; the one longest unused goes first and is read again when it comes back. */
const KEPT = 256;

const nextPage = (
  session: string,
  cursor: string | undefined,
  last: string | undefined
): typeof sessionMessages.input.Type => {
  const page = { include_image_data: false, limit: PAGE, session_id: session };
  if (cursor !== undefined) {
    return { ...page, cursor };
  }
  return last === undefined ? page : { ...page, after_entry_id: last };
};

/** Put it last, and let the one longest unused go when there are too many. */
const remember = <A>(all: Map<string, A>, key: string, value: A) => {
  all.delete(key);
  all.set(key, value);
  const [oldest] = all.keys();
  if (all.size > KEPT && oldest !== undefined) {
    all.delete(oldest);
  }
};

type Meta = NonNullable<typeof sessionGet.output.Type>["meta"];

/** `spawned_by` says only that an agent started the chat, not from which. */
const isStartedByAgent = ({ metadata }: Meta) =>
  parentOf(metadata ?? {}) !== undefined ||
  (metadata?.spawned_by ?? null) !== null;
/**
 * Whether nobody's words in it are the person's. An automation's first message holds the name its
 * agent gave it.
 */
const isByAgent = (meta: Meta) =>
  (meta.kind ?? "user") !== "user" || isStartedByAgent(meta);

interface Kept {
  readonly root: string;
  readonly key: string;
  readonly transcript: Transcript;
  readonly lock: Semaphore.Semaphore;
  last: string | undefined;
}

export class Conversations extends Context.Service<
  Conversations,
  {
    /**
     * The conversation as it stands now, or `outside` when the session manager has none by that
     * id. A read that fails fails: what could not be read must not pass for a short conversation.
     */
    readonly of: (
      session: string,
      reading: Reading
    ) => Effect.Effect<
      Conversation | "outside",
      CallFailed,
      IIIWorker | ReadOnlyMarks
    >;
  }
>()("rules/Conversations") {}

const metaOf = (session: string) =>
  call(sessionGet, { session_id: session }, { timeout: "2 seconds" }).pipe(
    Effect.map((found) => found?.meta)
  );

/** Which functions the entries call only read. One the engine has no longer counts as a write. */
const readersIn = Effect.fn("rules.readersInConversation")(function* readersIn(
  entries: readonly Entry[],
  { reads }: Reading
) {
  const marks = yield* ReadOnlyMarks;
  const called = [...new Set(entries.flatMap(calledIn))];
  const readers = yield* Effect.filter(
    called,
    (id) =>
      functionMatches(reads, id)
        ? Effect.succeed(true)
        : marks.of(id, undefined).pipe(
            Effect.flatMap(({ failed, readOnly }) =>
              // Kept, a slow answer would count as a write for as long as the chat is.
              failed === "TIMEOUT"
                ? Effect.fail(
                    new CallFailed({
                      code: failed,
                      functionId: functionInfo.id,
                      message: "the engine did not say in time what it does",
                    })
                  )
                : Effect.succeed(readOnly)
            )
          ),
    { concurrency: 8 }
  );
  return new Set(readers);
});

export const conversations = Layer.sync(Conversations, () => {
  const kept = new Map<string, Kept>();
  /** One count per conversation a person started: a chat its agent starts goes on with it. */
  const ledgers = new Map<string, Ledger>();
  /** What the person let each chat do: kept when the chat has to be read again. */
  const consents = new Map<string, Consent>();

  const readOn = Effect.fn("rules.readConversation")(function* readOn(
    session: string,
    at: Kept,
    reading: Reading
  ) {
    let cursor: string | undefined;
    do {
      const page = yield* call(
        sessionMessages,
        nextPage(session, cursor, at.last),
        { timeout: "2 seconds" }
      );
      const last = page.next_cursor ?? undefined;
      const readers = yield* readersIn(page.messages, reading);
      for (const [index, entry] of page.messages.entries()) {
        // Still being written, so read again at the next question. One with more after it was left
        // unfinished and stays as it is.
        if (
          entry.message?.streaming === true &&
          last === undefined &&
          index === page.messages.length - 1
        ) {
          return;
        }
        at.transcript.add(entry, (id) => readers.has(id));
        at.last = entry.entry_id;
      }
      cursor = last;
    } while (cursor !== undefined);
  });

  /** The conversation a person started, up from one an agent did. */
  const rootOf = Effect.fn("rules.rootConversation")(function* rootOf(
    session: string,
    parent: string | undefined
  ) {
    let root = session;
    let next = parent;
    for (let depth = 0; next !== undefined && depth < DEEPEST; depth += 1) {
      root = next;
      next = parentOf((yield* metaOf(next))?.metadata ?? {});
    }
    return root;
  });

  const begin = Effect.fn("rules.beginConversation")(function* begin(
    session: string,
    key: string,
    reading: Reading
  ) {
    const meta = yield* metaOf(session);
    if (meta === undefined) {
      return;
    }
    const root = yield* rootOf(session, parentOf(meta.metadata ?? {}));
    // Another question about it may have begun meanwhile.
    const begun = kept.get(session);
    if (begun?.key === key) {
      return begun;
    }
    // Kept at once: chats of one conversation may all be asked about for the first time together.
    const ledger = ledgers.get(root) ?? new Ledger();
    remember(ledgers, root, ledger);
    const consent = consents.get(session) ?? new Consent();
    remember(consents, session, consent);
    consent.forgetHeld();
    const fresh: Kept = {
      key,
      last: undefined,
      lock: Semaphore.makeUnsafe(1),
      root,
      transcript: new Transcript(
        {
          byAgent: isByAgent(meta),
          session,
          startedByAgent: isStartedByAgent(meta),
        },
        reading,
        { consent, ledger }
      ),
    };
    // Kept from the start: a read cut short goes on from there at the next question.
    remember(kept, session, fresh);
    return fresh;
  });

  const of = Effect.fn("rules.conversation")(function* of(
    session: string,
    reading: Reading
  ) {
    // Other settings read the same messages differently: start over.
    const key = JSON.stringify(reading);
    const before = kept.get(session);
    const at =
      before?.key === key ? before : yield* begin(session, key, reading);
    if (at === undefined) {
      return "outside" as const;
    }
    const whole = yield* at.lock
      .withPermits(1)(readOn(session, at, reading))
      .pipe(
        Effect.as(at),
        // Reading on from an entry that is gone fails: another branch of the chat is active.
        Effect.catch((error) =>
          Effect.gen(function* again() {
            // Slow is not gone: the next question goes on from here.
            if (error.code === "TIMEOUT") {
              return yield* Effect.fail(error);
            }
            if (kept.get(session) === at) {
              kept.delete(session);
            }
            if (before !== at) {
              return yield* Effect.fail(error);
            }
            const fresh = yield* begin(session, key, reading);
            if (fresh !== undefined) {
              yield* fresh.lock.withPermits(1)(readOn(session, fresh, reading));
            }
            return fresh;
          })
        )
      );
    if (whole === undefined) {
      return "outside" as const;
    }
    // Every one in use stays: a chat asked about often must not lose its count to 256 others.
    const { conversation } = whole.transcript;
    remember(kept, session, whole);
    remember(ledgers, whole.root, conversation.ledger);
    remember(consents, session, conversation.consent);
    return conversation;
  });

  return { of };
});
