import assert from "node:assert/strict";

import { Effect, Layer, Ref, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { store } from "../src/classes.ts";
import { preCall, status } from "../src/contracts.ts";
import type { Choice, Registry } from "../src/decide.ts";
import { preCallLive, statusLive } from "../src/guard.ts";
import { OWN_SESSION_READS, scopeOf } from "../src/own-session.ts";
import type { CallArguments, OwnSessionRead } from "../src/own-session.ts";
import { settings } from "../src/settings.ts";

/** Each session's files, as Session Manager has them. */
const FILES = new Map([
  ["s-mine", ["a-mine"]],
  ["s-theirs", ["a-theirs"]],
]);

/** Session Manager's list of a session's files, as a stand-in; `down` answers with a failure. */
const listAttachments = (down: boolean) =>
  implement(
    defineFunction({
      description: "Stand-in for session::list-attachments.",
      id: "session::list-attachments",
      input: Schema.Struct({ session_id: Schema.String }),
      output: Schema.Struct({
        attachments: Schema.Array(
          Schema.Struct({ attachment_id: Schema.String, name: Schema.String })
        ),
      }),
    }),
    ({ session_id }) =>
      down
        ? Effect.die(new Error("session manager is down"))
        : Effect.succeed({
            attachments: (FILES.get(session_id) ?? []).map((id) => ({
              attachment_id: id,
              name: "note.txt",
            })),
          })
  );

interface Options {
  readonly ownSessionReads?: readonly OwnSessionRead[];
  readonly deny?: readonly string[];
  readonly down?: boolean;
}

/** One agent call from session `s-mine` with these arguments, on the guard in mode list. */
const asMine = async (
  functionId: string,
  args: CallArguments,
  options: Options = {}
) => {
  const events: WideEvent[] = [];
  const registry = Ref.makeUnsafe<Registry | undefined>(undefined);
  const classes = Ref.makeUnsafe<ReadonlyMap<string, Choice>>(new Map());
  const worker = serve(
    preCallLive(registry, classes),
    listAttachments(options.down ?? false)
  ).pipe(
    Layer.provide(
      settings.of({
        changesNeedGate: false,
        asks: [],
        deny: options.deny ?? [],
        mode: "list",
        ownSessionReads: options.ownSessionReads ?? OWN_SESSION_READS,
        rateLimits: [],
        readOnlyOnly: [],
        reads: [],
        reviewedWorkers: [],
        unlimitedHarnesses: [],
        limitedNever: [],
        limitedToTurns: [],
        personAnyHarness: [],
        personChats: [],
        personHarnesses: [],
        personTurns: [],
        trustedMcpServers: [],
      })
    ),
    Layer.provide(store),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  // Built as a value, so fields the contract does not name pass as they would on the wire.
  const input = {
    call: { arguments: args, function_id: functionId },
    point: "pre_call",
    session_id: "s-mine",
  };
  const answer = await Effect.runPromise(
    call(preCall, input).pipe(Effect.provide(worker))
  );
  return { answer, events: JSON.stringify(events) };
};

const ELSEWHERE =
  /reads another chat's files or messages.*Open it in that chat or paste it here\./u;

test("a read of the calling session's own messages goes on", async () => {
  const { answer } = await asMine("session::messages", {
    session_id: "s-mine",
  });
  assert.deepEqual(answer, { decision: "continue" });
});

test("a read naming another session, or none, is refused with where to find it", async () => {
  const cases: CallArguments[] = [
    { session_id: "s-theirs" },
    {},
    { session_id: 7 },
    "s-mine",
    null,
  ];
  const runs = await Promise.all(
    cases.map(async (args) => await asMine("session::get-message", args))
  );
  for (const [index, { answer }] of runs.entries()) {
    assert.equal(answer.decision, "deny", JSON.stringify(cases[index]));
    assert.match(answer.reason ?? "", ELSEWHERE);
  }
});

test("read-attachment goes on only for a file of the calling session, named under it", async () => {
  const own = await asMine("session::read-attachment", {
    attachment_id: "a-mine",
    session_id: "s-mine",
  });
  assert.deepEqual(own.answer, { decision: "continue" });
  // Session Manager finds a file by its id in any session, so naming one's own session is not enough.
  const cases: CallArguments[] = [
    { attachment_id: "a-theirs", session_id: "s-mine" },
    { attachment_id: "a-theirs", session_id: "s-theirs" },
    { attachment_id: "a-theirs" },
    { session_id: "s-mine" },
  ];
  const runs = await Promise.all(
    cases.map(async (args) => await asMine("session::read-attachment", args))
  );
  for (const [index, { answer }] of runs.entries()) {
    assert.equal(answer.decision, "deny", JSON.stringify(cases[index]));
    assert.match(answer.reason ?? "", ELSEWHERE);
  }
});

test("read-attachment is refused when Session Manager cannot say whose file it is", async () => {
  const { answer } = await asMine(
    "session::read-attachment",
    { attachment_id: "a-mine", session_id: "s-mine" },
    { down: true }
  );
  assert.equal(answer.decision, "deny");
  assert.match(
    answer.reason ?? "",
    /could not check with Session Manager that the file is this chat's/u
  );
});

test("only the reads the setting names are kept to their session, and the setting opens nothing", async () => {
  const unnamed = await asMine(
    "session::messages",
    { session_id: "s-theirs" },
    { ownSessionReads: ["session::read-attachment"] }
  );
  assert.deepEqual(unnamed.answer, { decision: "continue" });
  const unset = await asMine(
    "session::messages",
    { session_id: "s-theirs" },
    { ownSessionReads: [] }
  );
  assert.deepEqual(unset.answer, { decision: "continue" });
  // A call the list refuses stays refused for the calling session too.
  const listed = await asMine(
    "session::messages",
    { session_id: "s-mine" },
    { deny: ["session::messages"] }
  );
  assert.equal(listed.answer.decision, "deny");
  assert.match(listed.answer.reason ?? "", /agent-guard: session::messages/u);
});

test("arguments the guard does not read never fail the hook, nor reach the wide event", async () => {
  const { answer, events } = await asMine("reader::read", {
    session_id: { nested: true },
    token: "MARKER-not-a-secret-own-session",
  });
  assert.deepEqual(answer, { decision: "continue" });
  assert.equal(events.includes("MARKER-not-a-secret-own-session"), false);
  const refused = await asMine("session::read-attachment", {
    attachment_id: "a-theirs",
    session_id: "s-mine",
  });
  assert.equal(refused.answer.decision, "deny");
  assert.equal(refused.events.includes("a-theirs"), false);
  assert.ok(refused.events.includes('"own_session":"refused"'));
});

test("scopeOf: own only when the named session is the caller's; no caller is never own", () => {
  assert.deepEqual(scopeOf("session::messages", "s-1", { session_id: "s-1" }), {
    kind: "own",
  });
  assert.deepEqual(
    scopeOf("session::messages", undefined, { session_id: "s-1" }),
    { kind: "other" }
  );
  assert.deepEqual(
    scopeOf("session::read-attachment", "s-1", {
      attachment_id: "a-1",
      session_id: "s-1",
    }),
    { file: "a-1", kind: "file", session: "s-1" }
  );
});

test("status reports the ownSessionReads the guard runs with, so verify compares what it enforces", async () => {
  const registry = Ref.makeUnsafe<Registry | undefined>(undefined);
  const classes = Ref.makeUnsafe<ReadonlyMap<string, Choice>>(new Map());
  const worker = serve(
    statusLive(Ref.makeUnsafe(false), registry, classes)
  ).pipe(
    Layer.provide(
      settings.of({
        changesNeedGate: false,
        asks: [],
        deny: [],
        mode: "default_deny",
        ownSessionReads: ["session::messages", "session::read-attachment"],
        rateLimits: [],
        readOnlyOnly: [],
        reads: [],
        reviewedWorkers: [],
        unlimitedHarnesses: [],
        limitedNever: [],
        limitedToTurns: [],
        personAnyHarness: [],
        personChats: [],
        personHarnesses: [],
        personTurns: [],
        trustedMcpServers: [],
      })
    ),
    Layer.provide(store),
    Layer.provideMerge(testLayer({ name: manifest.name }))
  );
  const answer = await Effect.runPromise(
    call(status, {}).pipe(Effect.provide(worker))
  );
  assert.deepEqual(answer.ownSessionReads, [
    "session::messages",
    "session::read-attachment",
  ]);
});
