// A scheduled send through Google's own tools: whatever leaves open whether the mail went out, it is
// sent no second time, the draft is only looked at after that, and the API is asked for nothing. Each
// is scheduled by a worker that still goes over the API: on the tools' way no new one can be.
import "iii-effect/private";
import assert from "node:assert/strict";

import { getAccount } from "connect/contracts";
import { toolReply, toolStandIn } from "connect/testing";
import type { ToolReply } from "connect/testing";
import { Route } from "connect/tools";
import { Duration, Effect, Layer, Predicate, Schema } from "effect";
import {
  gmailTools as published,
  googleBlocked,
  googleDeclined,
  googleRefusal,
} from "google-suite/testing/tools";
import {
  call,
  implement,
  memoryState,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { MemoryState } from "iii-effect";
import { sweepFunction } from "iii-effect-workflow";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { connectAccounts } from "removed-accounts/testing";
import { onTestFinished, test } from "vitest";

import { NotShownWhole } from "../src/asks.ts";
import {
  createScheduled,
  listScheduled,
  onAccountRemoved,
} from "../src/contracts.ts";
import type { Scheduled } from "../src/contracts.ts";
import { scheduleJournal } from "../src/rows.ts";
import { sendNow, Waits } from "../src/scheduled-send.ts";
import { tellPerson } from "../src/scheduled-tell.ts";
import { gmailTools as tools } from "../src/tools.ts";
import { DRAFT, SENDABLE } from "./drafts-there.ts";
import { once } from "./gate.ts";
import { account, gmail } from "./harness.ts";
import type { Options } from "./harness.ts";

const SHOWN = toolReply.answers({ id: "r1", messageId: "m9" });
const SENT = toolReply.answers({
  id: "m10",
  labelIds: ["SENT"],
  threadId: "t9",
});
const GONE = googleRefusal(404, "NOT_FOUND");
/** Answers of an address that is not there, or does not know the method: none is about a draft. */
const NOWHERE = [
  ["an HTTP 404", toolReply.http(404)],
  [
    "an HTTP 404 in the API's words",
    toolReply.http(404, { error: { code: 404, status: "NOT_FOUND" } }),
  ],
  ["an unknown method", toolReply.rpcError(-32_601, 404)],
] as const;

const Listed = Schema.Struct({ keys: Schema.Array(Schema.String) });
const keysOf = (state: MemoryState, scope: string) =>
  Schema.decodeUnknownSync(Listed)(state("state::list_keys", { scope })?.value)
    .keys;

/** The tool's own 404 without the code by which it says that there is no such draft. */
const OTHER_404 = googleRefusal(404, "OTHER");

/** What is said last of a mail whose draft nobody saw: not that it is still there. */
const LOOK_THERE =
  /iii could not see whether the draft is still in Gmail: look there, and under Sent, before you send it\.$/u;

/** Changes fields of what is stored there. */
const change = (
  state: MemoryState,
  slot: { readonly key: string; readonly scope: string },
  fields: Partial<Scheduled> | { readonly wakeUp: number }
) => {
  const stored = state("state::get", slot)?.value;
  assert.ok(Predicate.isObject(stored));
  state("state::set", { ...slot, value: { ...stored, ...fields } });
};

/** A state and the mails scheduled in it while everything still went over the API. */
const before = async (
  drafts: readonly string[],
  due = 0,
  options: Pick<Options, "connected"> = {}
) => {
  const state = memoryState();
  // Every scope the worker wrote, the histories of its runs among them.
  const scopes = new Set<string>();
  const { dispose, run } = gmail(() => DRAFT, {
    ...options,
    state,
  }).runtime((scope) => {
    scopes.add(scope);
  });
  for (const id of drafts) {
    // oxlint-disable-next-line no-await-in-loop -- one approval after the other.
    const created = await run(
      once(createScheduled, {
        ...SENDABLE,
        account: "work",
        id,
        send_at: new Date(Date.now() + 3_600_000).toISOString(),
      })
    );
    assert.ok(created._tag === "Success", String(created));
  }
  const clocks = () =>
    [...scopes].flatMap((scope) =>
      keysOf(state, scope).flatMap((key) =>
        key.startsWith("clock/") ? [{ key, scope }] : []
      )
    );
  await Effect.runPromise(
    waitFor("every run to wait", () => clocks().length === drafts.length)
  );
  await dispose();
  // Their time has come, whatever the clock says, unless the test says when.
  for (const slot of clocks()) {
    change(state, slot, { wakeUp: due });
  }
  return state;
};

/** What the rows and Google's tools know once those mails were due, on a worker that uses the tools. */
const afterwards = async (
  state: MemoryState,
  options: Pick<
    Parameters<typeof toolStandIn>[0],
    "answer" | "asks" | "isListed"
  >,
  { connected }: Pick<Options, "connected"> = {}
) => {
  const { door, faults, sent } = toolStandIn({ ...options, published, tools });
  const worker = gmail(() => DRAFT, {
    ...(connected !== undefined && { connected }),
    door,
    route: "tools",
    state,
  });
  const { dispose, run } = worker.runtime();
  onTestFinished(dispose);
  const swept = await run(call(sweepFunction("gmail"), {}));
  assert.ok(swept._tag === "Success", String(swept));
  let rows: readonly Scheduled[] = [];
  await Effect.runPromise(
    waitFor(
      "the scheduled sends to end",
      Effect.promise(async () => {
        const listed = await run(call(listScheduled, { all: true }));
        rows = listed._tag === "Success" ? listed.success.scheduled : [];
        return (
          rows.length > 0 &&
          rows.every(
            (row) =>
              row.status === "sent" ||
              row.status === "gone" ||
              row.person_told === true
          )
        );
      })
    )
  );
  assert.deepEqual(worker.sent, [], "the API is asked for nothing");
  assert.deepEqual(faults, []);
  return { rows, sent, told: worker.told };
};

/** One mail, scheduled before the switch and due after it. */
const planned = async (
  /** What a send is answered, by which one it is. */
  send: (nth: number) => ToolReply,
  {
    connected,
    due = 0,
    early,
    look = () => SHOWN,
    ...options
  }: Pick<Parameters<typeof toolStandIn>[0], "asks" | "isListed"> &
    Pick<Options, "connected"> & {
      /** When the worker that uses the tools finds it due; at once unless given. */
      readonly due?: number;
      readonly early?: Partial<Scheduled>;
      /** What a look at the draft is answered, by how many sends came before it. */
      readonly look?: (sends: number) => ToolReply;
    } = {}
) => {
  const known = connected === undefined ? {} : { connected };
  const state = await before(["r1"], due, known);
  if (early !== undefined) {
    // As a worker that stopped in the middle of the send left it.
    const [key = ""] = keysOf(state, "gmail.scheduled");
    change(state, { key, scope: "gmail.scheduled" }, early);
  }
  let sends = 0;
  const { rows, sent, told } = await afterwards(
    state,
    {
      ...options,
      answer: ({ tool }) => {
        if (tool === "get_draft") {
          return look(sends);
        }
        sends += 1;
        return send(sends);
      },
    },
    known
  );
  const [row] = rows;
  return {
    failure: row?.failure,
    looks: sent.filter(({ tool }) => tool === "get_draft").length,
    maybe: row?.may_have_gone_out,
    sends,
    status: row?.status,
    why: told[0]?.details,
  };
};

/** The same without what the person was told. */
const ended = async (...args: Parameters<typeof planned>) => {
  const { why: _, ...rest } = await planned(...args);
  return rest;
};

/** Looked at before the send, and once more at each of the four waits after it. */
const UNKNOWN = { looks: 5, maybe: true, sends: 1, status: "failed" };

test("a mail that went out is sent", async () => {
  assert.deepEqual(await ended(() => SENT), {
    failure: undefined,
    looks: 1,
    maybe: false,
    sends: 1,
    status: "sent",
  });
});

test.each([
  ["no data", toolReply.result({ content: [] }), "ServiceUnavailable"],
  ["half its data", toolReply.answers({ id: "m10" }), "ServiceUnavailable"],
  ["no whole answer", toolReply.breaks, "ServiceUnavailable"],
  ["a 429", toolReply.http(429), "ToolRefused"],
] as const)(
  "a send answered with %s is not made again, and the row says that it may be out",
  async (_, reply, failure) => {
    assert.deepEqual(await ended(() => reply), { ...UNKNOWN, failure });
  }
);

test("a draft that is gone after such an answer went out", async () => {
  assert.deepEqual(
    await ended(() => toolReply.breaks, {
      look: (sends) => (sends === 0 ? SHOWN : GONE),
    }),
    { failure: undefined, looks: 2, maybe: false, sends: 1, status: "sent" }
  );
});

test("a send a stopped worker had begun is only looked at", async () => {
  assert.deepEqual(
    await ended(() => SENT, { early: { may_have_gone_out: true } }),
    { ...UNKNOWN, failure: "ServiceUnavailable", looks: 4, sends: 0 }
  );
});

test("a try that reached nobody is made again", async () => {
  assert.deepEqual(
    await ended((nth) => (nth === 1 ? toolReply.unreachable : SENT)),
    { failure: undefined, looks: 2, maybe: false, sends: 2, status: "sent" }
  );
});

test("a draft changed since is not sent", async () => {
  const { sends, status } = await ended(() => SENT, {
    look: () => toolReply.answers({ id: "r1", messageId: "m8" }),
  });
  assert.deepEqual({ sends, status }, { sends: 0, status: "changed" });
});

test.each([
  [
    "over a question of its own",
    { asks: ({ tool }: { readonly tool: string }) => tool === "send_message" },
    SENT,
    "QuestionOpen",
  ],
  ["by refusing", {}, toolReply.asks, "ToolRefused"],
] as const)(
  "a mail Google wants the person's own yes for, said %s, is not sent, and they are told so",
  async (_, options, reply, failure) => {
    const { status, why = "", ...rest } = await planned(() => reply, options);
    assert.equal(rest.failure, failure);
    assert.equal(rest.maybe, false);
    assert.equal(status, "failed");
    assert.match(
      why,
      /was not sent, because Google wants your own yes to it first, and iii cannot ask you that for a scheduled mail\. The draft is still in Gmail: send it there\.$/u
    );
  }
);

test("a tool connect does not list yet is tried again, and the mail goes out once", async () => {
  let asked = 0;
  assert.deepEqual(
    await ended(() => SENT, {
      isListed: () => {
        asked += 1;
        return asked > 2;
      },
    }),
    { failure: undefined, looks: 1, maybe: false, sends: 1, status: "sent" }
  );
  // Known for the look and not for the send: that try sent nothing either.
  let sends = 0;
  assert.deepEqual(
    await ended(() => SENT, {
      isListed: (tool) => {
        sends += tool === "send_message" ? 1 : 0;
        return tool !== "send_message" || sends > 1;
      },
    }),
    { failure: undefined, looks: 2, maybe: false, sends: 1, status: "sent" }
  );
});

test("a tool connect never lists ends the send, and the person is told", async () => {
  const { why = "", ...rest } = await planned(() => SENT, {
    isListed: () => false,
  });
  assert.deepEqual(rest, {
    failure: "ToolNotListed",
    looks: 0,
    maybe: false,
    sends: 0,
    status: "failed",
  });
  assert.match(why, /iii was not ready to send it, as right after an update/u);
});

test("mails due at once each go out once, and each is looked at when that is unclear", async () => {
  const { rows, sent } = await afterwards(await before(["r1", "r2", "r3"]), {
    answer: ({ arguments: { draftId }, tool }) => {
      if (tool === "get_draft") {
        return SHOWN;
      }
      return draftId === "r1" ? toolReply.breaks : SENT;
    },
  });
  assert.deepEqual(
    Object.fromEntries(rows.map((row) => [row.draft_id, row.status])),
    { r1: "failed", r2: "sent", r3: "sent" }
  );
  assert.deepEqual(
    sent
      .filter(({ tool }) => tool === "send_message")
      .map(({ arguments: { draftId } }) => String(draftId))
      .toSorted((a, b) => a.localeCompare(b)),
    ["r1", "r2", "r3"]
  );
});

test("a new mail is not scheduled on that way: nothing is asked and no row is written", async () => {
  const { door, sent } = toolStandIn({
    answer: () => SHOWN,
    published,
    tools,
  });
  const worker = gmail(() => DRAFT, { door, route: "tools" });
  const refused = await worker.run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: new Date().toISOString(),
    })
  );
  assert.ok(
    refused._tag === "Failure" && refused.failure instanceof NotShownWhole
  );
  assert.deepEqual([...sent, ...worker.sent], []);
  assert.deepEqual(keysOf(worker.state, "gmail.scheduled"), []);
});

test.each(NOWHERE)(
  "%s at the look is tried again, and then nothing was sent and the person is told",
  async (_, reply) => {
    const { why = "", ...rest } = await planned(() => SENT, {
      look: () => reply,
    });
    assert.deepEqual(rest, {
      failure: "ServiceUnavailable",
      looks: 5,
      maybe: false,
      sends: 0,
      status: "failed",
    });
    assert.match(why, /Gmail could not be reached or had no time for it\./u);
    assert.match(why, LOOK_THERE);
  }
);

test.each(NOWHERE)(
  "%s at the send is tried again, and the mail goes out once",
  async (_, reply) => {
    assert.deepEqual(await ended((nth) => (nth === 1 ? reply : SENT)), {
      failure: undefined,
      looks: 2,
      maybe: false,
      sends: 2,
      status: "sent",
    });
    const { failure, maybe, status } = await ended(() => reply);
    assert.deepEqual(
      { failure, maybe, status },
      { failure: "ServiceUnavailable", maybe: false, status: "failed" }
    );
  }
);

test("a 404 that does not say the draft is gone ends the send, and the person is told to look", async () => {
  const atLook = await planned(() => SENT, { look: () => OTHER_404 });
  const atSend = await planned(() => OTHER_404);
  for (const [{ why = "", ...rest }, sends] of [
    [atLook, 0],
    [atSend, 1],
  ] as const) {
    assert.deepEqual(rest, {
      failure: "ServiceRefused",
      looks: 1,
      maybe: false,
      sends,
      status: "failed",
    });
    assert.match(why, /Gmail refused it\./u);
    assert.match(why, LOOK_THERE);
  }
});

test("a draft gone at the send, under a name another account has by then, is not said to be there", async () => {
  const connected = connectAccounts("gmail", "google");
  connected.add("work");
  const { why = "", ...rest } = await planned(
    () => {
      connected.change("work", {
        account_id: "00000000-0000-4000-8000-000000000099",
        connected_at: "2026-12-02T00:00:00.000Z",
      });
      return GONE;
    },
    { connected }
  );
  assert.deepEqual(rest, {
    failure: "AccountChanged",
    looks: 1,
    maybe: false,
    sends: 1,
    status: "failed",
  });
  assert.match(
    why,
    /iii could not see whether the draft is still in Gmail of the account you scheduled it from/u
  );
});

test.each([...NOWHERE, ["a 404 without its code", OTHER_404]] as const)(
  "%s after a lost answer does not say that the mail went out",
  async (_, reply) => {
    assert.deepEqual(
      await ended(() => toolReply.breaks, {
        look: (sends) => (sends === 0 ? SHOWN : reply),
      }),
      { ...UNKNOWN, failure: "ServiceUnavailable" }
    );
  }
);

test("a mail its own timer wakes ends too, when its send was unclear", async () => {
  assert.deepEqual(
    await ended(() => toolReply.breaks, { due: Date.now() + 1500 }),
    { ...UNKNOWN, failure: "ServiceUnavailable" }
  );
});

test("the look after an unclear send needs no invocation around it", async () => {
  const state = await before(["r1"]);
  const [key = ""] = keysOf(state, "gmail.scheduled");
  change(
    state,
    { key, scope: "gmail.scheduled" },
    { may_have_gone_out: true, status: "sending" }
  );
  const { door, sent } = toolStandIn({ answer: () => GONE, published, tools });
  const outcome = await Effect.runPromise(
    sendNow({ account: "work", draft_id: "r1", id: key }).pipe(
      Effect.provide(
        Layer.mergeAll(
          scheduleJournal,
          door,
          serve(
            implement(getAccount, ({ account: name = "work" }) =>
              Effect.succeed(account(name))
            )
          )
        ).pipe(
          Layer.provideMerge(
            testLayer({
              caller: { worker: "test-worker" },
              name: "gmail",
              state: withJournalScopes(state),
            })
          )
        )
      ),
      Effect.provideService(Route, "tools"),
      Effect.provideService(Waits, {
        notices: [],
        state: Duration.millis(1),
        tries: [Duration.millis(1)],
      })
    )
  );
  assert.deepEqual(outcome, { may_have_gone_out: false, status: "sent" });
  assert.equal(sent.length, 1);
});

/** What is said last of a mail that did not go out: nothing here can be scheduled again. */
const SEND_IT_THERE = /The draft is still in Gmail: send it there\.$/u;

test.each([
  [
    "the person said no",
    googleDeclined,
    /Google asked for a yes to it, and the answer was no\./u,
  ],
  [
    "an administrator does not let agents",
    googleBlocked,
    /an administrator of that account does not let agents send its mail\./u,
  ],
  [
    "Google refused it",
    googleRefusal(403, "PERMISSION_DENIED"),
    /Gmail refused it\./u,
  ],
  [
    "there is no sign-in for agents",
    toolReply.http(401),
    /no sign-in for agents that works for that account.* not the account's own sign-in\./u,
  ],
] as const)(
  "when %s the person is told so, and only what they can do",
  async (what, reply, said) => {
    const { why = "" } = await planned(() => reply);
    assert.match(why, said);
    assert.match(why, SEND_IT_THERE);
    if (what !== "Google refused it") {
      assert.doesNotMatch(why, /Gmail refused it|sign in again/u);
    }
  }
);

test("a changed draft is told of without offering to schedule it", async () => {
  const { status, why = "" } = await planned(() => SENT, {
    look: () => toolReply.answers({ id: "r1", messageId: "m8" }),
  });
  assert.equal(status, "changed");
  assert.match(why, /its draft changed after you approved it\./u);
  assert.match(why, SEND_IT_THERE);
});

/** What the person is told of a mail that failed on the tools' way, its account having Gmail or not. */
const toldOf = async (fields: Partial<Scheduled>, services = ["gmail"]) => {
  const connected = connectAccounts("gmail", "google");
  connected.add("work");
  connected.change("work", { services });
  const { run, told } = gmail(() => DRAFT, { connected });
  const result = await run(
    tellPerson({
      account: "work",
      by_tools: true,
      draft_id: "r1",
      draft_message_id: "m9",
      id: "s1",
      may_have_gone_out: false,
      scheduled_at: "2026-12-26T08:00:00.000Z",
      send_at: "2026-12-26T09:00:00.000Z",
      status: "failed",
      ...fields,
    }).pipe(Effect.provideService(Route, "tools"))
  );
  assert.ok(result._tag === "Success", String(result));
  return told[0]?.details ?? "";
};

test("a missing sign-in for agents is not blamed where Gmail is turned off", async () => {
  const failure = "SignInRequired";
  assert.match(
    await toldOf({ failure }, ["google-drive"]),
    /Gmail is turned off for that account\./u
  );
  assert.match(await toldOf({ failure }), /no sign-in for agents/u);
});

test("a limit is told of as a limit, not as somebody's no", async () => {
  const why = await toldOf({ failure: "ToolRefused", refused_by: "limit" });
  assert.match(why, /Google takes no more calls from iii for now\./u);
  assert.doesNotMatch(why, /the answer was no/u);
});

test("under another account's name a draft nobody saw is not said to be there", async () => {
  const failure = "AccountChanged";
  assert.match(
    await toldOf({ draft_unseen: true, failure }),
    /iii could not see whether the draft is still in Gmail of the account you scheduled it from/u
  );
  assert.match(
    await toldOf({ failure }),
    /The draft is still in Gmail of the account you scheduled it from: send it there\.$/u
  );
});

test.each([true, false])(
  "a send cut short says that nobody saw its draft, unless it may be out: %s",
  async (wasAsked) => {
    const connected = connectAccounts("gmail", "google");
    connected.add("work");
    const state = await before(["r1"], Date.now() + 3_600_000, { connected });
    const [key = ""] = keysOf(state, "gmail.scheduled");
    change(
      state,
      { key, scope: "gmail.scheduled" },
      {
        may_have_gone_out: wasAsked,
        sending_since: "2026-12-01T00:00:00.000Z",
        status: "sending",
      }
    );
    const { door, sent } = toolStandIn({
      answer: () => SHOWN,
      published,
      tools,
    });
    const { dispose, run } = gmail(() => DRAFT, {
      connected,
      door,
      route: "tools",
      state,
    }).runtime();
    onTestFinished(dispose);
    // Its run comes to rest first: one under way ends by itself.
    await run(call(sweepFunction("gmail"), {}));
    let row: Scheduled | undefined;
    await Effect.runPromise(
      waitFor(
        "the send to be ended",
        Effect.promise(async () => {
          await run(call(onAccountRemoved, {}));
          const listed = await run(call(listScheduled, { all: true }));
          row =
            listed._tag === "Success" ? listed.success.scheduled[0] : undefined;
          return row?.status === "failed";
        })
      )
    );
    assert.equal(row?.failure, "OutcomeUnknown");
    assert.equal(row.by_tools, true);
    assert.equal(row.may_have_gone_out, wasAsked);
    assert.equal(row.draft_unseen, wasAsked ? undefined : true);
    assert.deepEqual(sent, []);
    assert.match(
      await toldOf({ ...row, account: "work" }),
      wasAsked ? /may have gone out: Gmail did not say/u : LOOK_THERE
    );
  }
);
