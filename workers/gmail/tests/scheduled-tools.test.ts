// A scheduled send through Google's own tools: whatever leaves open whether the mail went out, it is
// sent no second time, the draft is only looked at after that, and the API is asked for nothing.
import "iii-effect/private";
import assert from "node:assert/strict";

import { toolReply, toolStandIn } from "connect/testing";
import type { ToolReply, ToolSent } from "connect/testing";
import { Effect, Predicate } from "effect";
import {
  gmailTools as published,
  googleRefusal,
} from "google-suite/testing/tools";
import { call, waitFor } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { createScheduled, listScheduled } from "../src/contracts.ts";
import type { Scheduled } from "../src/contracts.ts";
import { gmailTools as tools } from "../src/tools.ts";
import { DRAFT, SENDABLE } from "./drafts-there.ts";
import { once } from "./gate.ts";
import { gmail } from "./harness.ts";

const SHOWN = toolReply.answers({ id: "r1", messageId: "m9" });
const SENT = toolReply.answers({
  id: "m10",
  labelIds: ["SENT"],
  threadId: "t9",
});
const GONE = googleRefusal(404, "NOT_FOUND");

/** What the row and Google's tools know once a send planned for soon has ended. */
const planned = async (
  /** What a send is answered, by which one it is. */
  send: (nth: number) => ToolReply,
  {
    asks = () => false,
    early,
    look = () => SHOWN,
  }: {
    readonly asks?: (sent: ToolSent) => boolean;
    readonly early?: Partial<Scheduled>;
    /** What a look at the draft is answered, by how many sends came before it. */
    readonly look?: (sends: number) => ToolReply;
  } = {}
) => {
  let sends = 0;
  const { door, faults, sent } = toolStandIn({
    answer: ({ tool }) => {
      if (tool === "get_draft") {
        return look(sends);
      }
      sends += 1;
      return send(sends);
    },
    asks,
    published,
    tools,
  });
  const worker = gmail(() => DRAFT, { door, route: "tools" });
  const { dispose, run } = worker.runtime();
  onTestFinished(dispose);
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: new Date(Date.now() + 200).toISOString(),
    })
  );
  assert.ok(created._tag === "Success", String(created));
  // The person's own yes is held against the whole draft, which only the API shows.
  const atCreation = worker.sent.length;
  if (early !== undefined) {
    // As a worker that stopped in the middle of the send left it.
    const slot = { key: created.success.id, scope: "gmail.scheduled" };
    const stored = worker.state("state::get", slot)?.value;
    assert.ok(Predicate.isObject(stored));
    worker.state("state::set", { ...slot, value: { ...stored, ...early } });
  }
  let row: Scheduled | undefined;
  await Effect.runPromise(
    waitFor(
      "the scheduled send to end",
      Effect.promise(async () => {
        const listed = await run(call(listScheduled, { all: true }));
        row = listed._tag === "Success" ? listed.success.scheduled[0] : row;
        return row?.status !== "waiting" && row?.status !== "sending";
      })
    )
  );
  assert.equal(worker.sent.length, atCreation);
  assert.deepEqual(faults, []);
  const { failure, may_have_gone_out: maybe, status } = row ?? {};
  return {
    failure,
    looks: sent.filter(({ tool }) => tool === "get_draft").length,
    maybe,
    sends,
    status,
  };
};

/** Looked at before the send, and once more at each of the four waits after it. */
const UNKNOWN = { looks: 5, maybe: true, sends: 1, status: "failed" };

test("a mail that went out is sent", async () => {
  assert.deepEqual(await planned(() => SENT), {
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
    assert.deepEqual(await planned(() => reply), { ...UNKNOWN, failure });
  }
);

test("a draft that is gone after such an answer went out", async () => {
  assert.deepEqual(
    await planned(() => toolReply.breaks, {
      look: (sends) => (sends === 0 ? SHOWN : GONE),
    }),
    { failure: undefined, looks: 2, maybe: false, sends: 1, status: "sent" }
  );
});

test("a send a stopped worker had begun is only looked at", async () => {
  assert.deepEqual(
    await planned(() => SENT, { early: { may_have_gone_out: true } }),
    { ...UNKNOWN, failure: "ServiceUnavailable", looks: 4, sends: 0 }
  );
});

test("a try that reached nobody is made again", async () => {
  assert.deepEqual(
    await planned((nth) => (nth === 1 ? toolReply.unreachable : SENT)),
    { failure: undefined, looks: 2, maybe: false, sends: 2, status: "sent" }
  );
});

test("a draft changed since is not sent", async () => {
  const { sends, status } = await planned(() => SENT, {
    look: () => toolReply.answers({ id: "r1", messageId: "m8" }),
  });
  assert.deepEqual({ sends, status }, { sends: 0, status: "changed" });
});

test("a question nobody is there to answer leaves the mail unsent, and says so", async () => {
  assert.deepEqual(
    await planned(() => SENT, { asks: ({ tool }) => tool === "send_message" }),
    {
      failure: "QuestionOpen",
      looks: 1,
      maybe: false,
      sends: 0,
      status: "failed",
    }
  );
});

test("mails due at once each go out once, and each is looked at when that is unclear", async () => {
  const { door, sent } = toolStandIn({
    answer: ({ arguments: { draftId }, tool }) => {
      if (tool === "get_draft") {
        return SHOWN;
      }
      return draftId === "r1" ? toolReply.breaks : SENT;
    },
    published,
    tools,
  });
  const { dispose, run } = gmail(() => DRAFT, {
    door,
    route: "tools",
  }).runtime();
  onTestFinished(dispose);
  const at = new Date(Date.now() + 400).toISOString();
  for (const id of ["r1", "r2", "r3"]) {
    // oxlint-disable-next-line no-await-in-loop -- one approval after the other.
    const created = await run(
      once(createScheduled, { ...SENDABLE, account: "work", id, send_at: at })
    );
    assert.ok(created._tag === "Success", String(created));
  }
  let ended: readonly (readonly [string, string])[] = [];
  await Effect.runPromise(
    waitFor(
      "all of them to end",
      Effect.promise(async () => {
        const listed = await run(call(listScheduled, { all: true }));
        const rows = listed._tag === "Success" ? listed.success.scheduled : [];
        ended = rows.map((row) => [row.draft_id, row.status]);
        return rows.every(
          ({ status }) => status !== "waiting" && status !== "sending"
        );
      })
    )
  );
  assert.deepEqual(Object.fromEntries(ended), {
    r1: "failed",
    r2: "sent",
    r3: "sent",
  });
  assert.deepEqual(
    sent
      .filter(({ tool }) => tool === "send_message")
      .map(({ arguments: { draftId } }) => String(draftId))
      .toSorted((a, b) => a.localeCompare(b)),
    ["r1", "r2", "r3"]
  );
});
