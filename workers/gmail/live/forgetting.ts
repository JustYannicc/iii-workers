// The proof on a scratch engine that what gmail keeps goes with the account: this plays connect and
// Gmail, and schedules, renames and removes through the engine, while the real gmail worker runs.
//
//   pnpm engine --with cron
//   node --env-file=.env --import ./scripts/engine-check.ts workers/gmail/live/forgetting.ts &
//   # Once the stand-in has written its public key, in another terminal:
//   APPROVAL_RECEIPT_KEY_FILE="$PWD/.iii/engine/gmail-proof.pub" pnpm --filter gmail dev
//
// It stands in for approval-gate too, and sends as the agent harness what the person approved.
// It prints a line per check and exits non-zero on a failed one. What state holds is read from its
// files (STATE_DIR), since gmail's scopes are its own. It refuses an engine that serves connect.
import { generateKeyPairSync } from "node:crypto";
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { accountChanged, registerService, request } from "connect/contracts";
import { asSent } from "connect/testing";
import { Effect, Layer, ManagedRuntime, Schedule, Schema } from "effect";
import {
  call,
  defineFunction,
  implement,
  layer,
  observe,
  raise,
  runMain,
  serve,
} from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import { connectAccounts } from "removed-accounts/testing";

import { refuseSharedEngine } from "../../../packages/google-suite/live/own-engine.ts";
import {
  accountRemovalCosts,
  beforeAccountRemoval,
  createScheduled,
  createSnoozed,
  getDraft,
  listScheduled,
  messageReceived,
  onAccountRemoved,
} from "../src/contracts.ts";

refuseSharedEngine();
const { STATE_DIR = ".iii/engine/data/state" } = process.env;

const connected = connectAccounts("gmail", "google");
const work = connected.add("work");
connected.add("home");
const sends: string[] = [];
/** The conversations Gmail was asked to put back in the inbox. */
const putBack: string[] = [];

/** The person's approval of each send, which reaches gmail through the agent harness alone. */
const gate = new GateStandIn();
// The separate worker needs the public half to check that the whole call was shown.
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const file = ".iii/engine/gmail-proof.pub";
writeFileSync(file, publicKey.export({ format: "pem", type: "spki" }), {
  flag: "wx",
});
process.on("exit", () => {
  unlinkSync(file);
});
gate.signing = { key: privateKey };
const SESSION = "s_1";
const harness = ManagedRuntime.make(
  layer({
    description: "Stands in for the agent harness.",
    name: "harness",
    version: "0.0.0",
  })
);

/** Listens for new mail, so that gmail watches each mailbox. */
const heard = defineFunction({
  description: "Takes each new mail and does nothing with it.",
  id: "connect::heard-mail",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({}),
  readOnly: true,
});

const connect = Layer.mergeAll(
  connected.layer,
  serve(
    gate.consume,
    implement(registerService, ({ id }) =>
      Effect.succeed({
        service: id,
        sign_in_url: "http://127.0.0.1/connect/start",
      })
    ),
    implement(accountChanged, (event) => Effect.succeed(event)),
    implement(heard, () => Effect.succeed({})),
    implement(request, (given) =>
      Effect.gen(function* gmailAnswers() {
        const sent = asSent(given);
        const answer = (body: Schema.Json) => ({
          account: sent.account ?? "work",
          body,
          content_type: "application/json",
          headers: {},
          labels: [],
          status: 200,
        });
        const name = sent.account ?? "work";
        if (sent.path.endsWith("/profile")) {
          return answer({
            emailAddress: `${name}@example.com`,
            historyId: `read-to-${name}`,
            messagesTotal: 0,
            threadsTotal: 0,
          });
        }
        if (sent.path.endsWith("/history")) {
          return answer({ historyId: `read-to-${name}` });
        }
        if (
          sent.path.endsWith("/batchModify") &&
          JSON.stringify(sent.body).includes('"addLabelIds":["INBOX"')
        ) {
          putBack.push(JSON.stringify(sent.body));
        }
        if (sent.path.includes("/threads/")) {
          const id = sent.path.split("/").at(-1) ?? "";
          return answer({ id, messages: [{ id: `m-${id}`, threadId: id }] });
        }
        if (!sent.path.endsWith("/drafts/send")) {
          const id = sent.path.split("/").at(-1) ?? "";
          return answer({
            id,
            message: {
              id: `m-${id}`,
              payload: {
                body: { data: "SGk", size: 2 },
                headers: [
                  { name: "To", value: "ada@example.com" },
                  { name: "Subject", value: "Hi" },
                ],
                mimeType: "text/plain",
              },
              threadId: "t1",
            },
          });
        }
        sends.push(JSON.stringify(sent.body));
        // Long enough for the account to be removed while Gmail is asked.
        yield* Effect.sleep("15 seconds");
        return answer({ id: "m-sent", threadId: "t1" });
      })
    )
  )
);

const said = (account: string) =>
  raise(accountChanged, {
    account,
    at: new Date().toISOString(),
    message: `Google (${account}) was removed.`,
    service: "google",
    status: "removed",
  });

const inState = (text: string) =>
  readdirSync(STATE_DIR).some((name) =>
    readFileSync(path.join(STATE_DIR, name)).includes(text)
  );

let failed = false;
const check = (what: string, holds: boolean) =>
  Effect.sync(() => {
    console.log(`${holds ? "ok  " : "FAIL"} ${what}`);
    failed ||= !holds;
  });

class WaitedInVain extends Schema.TaggedError<WaitedInVain>()("WaitedInVain", {
  what: Schema.String,
}) {}

const schedule = (account: string, draft: string, ms: number) =>
  Effect.gen(function* scheduleOne() {
    const { sendable } = yield* call(getDraft, { account, id: draft });
    if (sendable === null) {
      return yield* new WaitedInVain({ what: "a draft that can be sent" });
    }
    const input = {
      ...sendable,
      account,
      id: draft,
      send_at: new Date(Date.now() + ms).toISOString(),
    };
    gate.allowShownWhole(createScheduled, input, SESSION);
    return yield* Effect.promise(
      async () =>
        await harness.runPromise(
          call(createScheduled, input, {
            metadata: { __harness_session: SESSION },
          })
        )
    );
  });
/** When this run began: rows of a run before it, in the same state, are not this one's. */
const began = new Date().toISOString();
const rows = call(listScheduled, { all: true }).pipe(
  Effect.map(({ scheduled }) =>
    scheduled.filter(({ scheduled_at }) => scheduled_at >= began)
  )
);

/** Waits up to four minutes for `holds`, asking every half second; not answering is not yet. */
const until = <E, R>(what: string, holds: Effect.Effect<boolean, E, R>) =>
  holds.pipe(
    Effect.orElseSucceed(() => false),
    Effect.filterOrFail(
      (now) => now,
      () => new WaitedInVain({ what })
    ),
    Effect.retry(
      Schedule.max([Schedule.spaced("500 millis"), Schedule.recurs(480)])
    )
  );

const proof = Effect.gen(function* prove() {
  yield* until("gmail to answer", rows.pipe(Effect.as(true)));
  yield* schedule("work", "draft-waiting", 3_600_000);
  yield* schedule("home", "draft-other", 3_600_000);
  yield* schedule("work", "draft-in-flight", 65_000);
  yield* call(createSnoozed, {
    account: "work",
    thread_id: "thread-snoozed",
    until: new Date(Date.now() + 3_600_000).toISOString(),
  });
  yield* until(
    "state to be on disk",
    Effect.sync(() => inState("draft-waiting"))
  );
  yield* check("what is kept is in state", inState("draft-in-flight"));
  yield* observe(messageReceived, heard);
  yield* until(
    "both mailboxes to be watched",
    Effect.sync(() => inState("read-to-work") && inState("read-to-home"))
  );

  const { counts } = yield* call(accountRemovalCosts, {
    account_id: work.account_id,
    connected_at: work.connected_at,
  });
  yield* check(
    "gmail tells connect, and it alone, what a removal would stop",
    counts.mails === 2 && counts.conversations === 1
  );

  // The other account, which stays renamed: a send that is due after a rename fails, as the README
  // says, so the one in flight below is of an account that was not.
  connected.rename("home", "house");
  yield* said("home");
  yield* Effect.sleep("3 seconds");
  yield* check("a rename keeps every row", (yield* rows).length === 3);
  yield* until(
    "Gmail to be asked to send",
    Effect.sync(() => sends.length === 1)
  );
  const { counts: undone } = yield* call(beforeAccountRemoval, {
    account: "work",
    account_id: work.account_id,
    connected_at: work.connected_at,
  });
  yield* check(
    "its snoozed conversation is back in the inbox before the account goes",
    undone.conversations === 0 &&
      putBack.length === 1 &&
      putBack[0]?.includes("thread-snoozed") === true
  );
  connected.remove("work");
  yield* said("work");
  const during = yield* until(
    "the waiting send to go",
    rows.pipe(
      Effect.map(
        (all) => !all.some(({ draft_id }) => draft_id === "draft-waiting")
      )
    )
  ).pipe(Effect.andThen(rows));
  yield* check(
    "the one being sent stays, as sending",
    during.some(
      ({ draft_id, status }) =>
        draft_id === "draft-in-flight" && status === "sending"
    )
  );
  yield* until(
    "only the other account's row to be left",
    rows.pipe(Effect.map((all) => all.length === 1))
  );
  yield* check("the mail in flight went out once", sends.length === 1);
  yield* until(
    "state's files to hold nothing of the removed account's",
    Effect.sync(
      () =>
        !inState("draft-waiting") &&
        !inState("draft-in-flight") &&
        !inState("thread-snoozed") &&
        !inState("read-to-work")
    )
  );
  yield* check(
    "nothing of it is left on disk, the history and how far its mail was read included",
    true
  );
  yield* check(
    "the other account's send, and how far its mail was read, are still there",
    inState("draft-other") && inState("read-to-home")
  );
  const again = yield* call(onAccountRemoved, {});
  yield* check(
    "a later look finds nothing to do",
    again.forgotten === 0 && again.waiting === 0
  );
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logError("the proof failed", cause).pipe(
      Effect.andThen(check("the proof ran to its end", false))
    )
  ),
  Effect.andThen(Effect.sync(() => process.exit(failed ? 1 : 0)))
);

runMain(
  Layer.effectDiscard(Effect.forkScoped(proof)).pipe(
    Layer.provideMerge(connect),
    Layer.provide(
      layer({
        description: "Stands in for connect and Gmail.",
        name: "connect",
        version: "0.0.0",
      })
    )
  )
);
