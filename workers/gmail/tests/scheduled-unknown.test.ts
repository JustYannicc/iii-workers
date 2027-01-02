// A scheduled send nobody knows the end of is not sent again, and of every send that did not go
// out the person is told why, again until it reached them.
import assert from "node:assert/strict";

import type { Answer, Sent } from "connect/testing";
import { Effect, Predicate, Schema } from "effect";
import { call, waitFor } from "iii-effect";
import { Failure as NotifyFailure } from "notify/contracts";
import { connectAccounts } from "removed-accounts/testing";
import { test } from "vitest";

import { createScheduled, listScheduled } from "../src/contracts.ts";
import type { Scheduled } from "../src/contracts.ts";
import { DRAFT, draftOf, SENDABLE } from "./drafts-there.ts";
import { once } from "./gate.ts";
import { gmail, ok, refused } from "./harness.ts";
import type { Options } from "./harness.ts";
import { sendsMeet } from "./not-taken.ts";
import type { Meets } from "./not-taken.ts";

const SCOPE = "gmail.scheduled";
const GONE = refused(404, "Requested entity was not found.");
const BUSY = refused(503, "Backend Error");
const MOVED = refused(302, "Found");

const isSend = ({ path }: Sent) => path.endsWith("/drafts/send");
/** What notify::send fails with, some of it messages' own. */
const noticeFailure = Schema.decodeUnknownSync(NotifyFailure);

/** The worker's look at the draft at its time, not the one at scheduling. */
const isLook = ({ query }: Sent) => query?.format === "minimal";

/** Schedules a mail for soon with Gmail answering so, and waits until its row is as wanted. */
const scheduled = async (
  answer: (request: Sent) => Answer,
  until: (row: Scheduled) => boolean,
  options: Options & {
    readonly early?: Partial<Scheduled>;
    readonly onScheduled?: () => void;
  } = {}
) => {
  const worker = gmail(
    (request) => (isSend(request) || isLook(request) ? answer(request) : DRAFT),
    options
  );
  const { dispose, run } = worker.runtime();
  const created = await run(
    once(createScheduled, {
      ...SENDABLE,
      account: "work",
      id: "r1",
      send_at: new Date(Date.now() + 200).toISOString(),
    })
  );
  assert.ok(created._tag === "Success", JSON.stringify(created));
  options.onScheduled?.();
  const slot = { key: created.success.id, scope: SCOPE };
  const stored = worker.state("state::get", slot)?.value;
  assert.ok(Predicate.isObject(stored));
  if (options.early !== undefined) {
    worker.state("state::set", {
      ...slot,
      value: { ...stored, ...options.early },
    });
  }
  const now = async () => {
    const listed = await run(call(listScheduled, { all: true }));
    return listed._tag === "Success" ? listed.success.scheduled[0] : undefined;
  };
  let row: Scheduled | undefined;
  await Effect.runPromise(
    waitFor(
      "the scheduled send to end",
      Effect.promise(now).pipe(
        Effect.map((each) => {
          row = each;
          return each !== undefined && until(each);
        })
      )
    )
  );
  await dispose();
  assert.ok(row !== undefined);
  return {
    row,
    sends: worker.sent.filter(isSend).length,
    told: worker.told,
  };
};

const isTold = (row: Scheduled) => row.person_told === true;

test("after a lost answer it is not sent again: a draft that is gone went out", async () => {
  for (const lost of [ok({ unexpected: true }), BUSY, MOVED]) {
    let isAsked = false;
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other.
    const { row, sends, told } = await scheduled(
      (request) => {
        if (isSend(request)) {
          isAsked = true;
          return lost;
        }
        return isAsked ? GONE : DRAFT;
      },
      ({ status }) => status === "sent"
    );
    assert.equal(row.may_have_gone_out, false);
    assert.equal(sends, 1);
    assert.deepEqual(told, []);
  }
});

test("when the draft is still there nobody knows, and the person is told so", async () => {
  const { row, sends, told } = await scheduled(
    (request) => (isSend(request) ? BUSY : DRAFT),
    isTold
  );
  assert.equal(row.status, "failed");
  assert.equal(row.may_have_gone_out, true);
  assert.equal(row.gmail_status, 503);
  assert.equal(sends, 1);
  assert.equal(told.length, 1);
  assert.equal(told[0]?.title, "A scheduled mail may have gone out");
  assert.match(told[0]?.details ?? "", /It is not sent again/u);
  assert.equal(told[0]?.details?.match(/\blook/giu)?.length, 1);
});

/** One scheduled mail whose sends meet these; `later` is the draft from the second look on. */
const meeting = async (
  meets: readonly Meets[],
  until: (row: Scheduled) => boolean,
  later = DRAFT
) => {
  const { intercept, steps } = sendsMeet(meets);
  let looks = 0;
  const ended = await scheduled(
    (request) => {
      if (isSend(request)) {
        return ok({ id: "m10", threadId: "t9" });
      }
      looks += 1;
      return looks === 1 ? DRAFT : later;
    },
    until,
    { intercept }
  );
  return { ...ended, tries: steps.filter((step) => step === "send").length };
};

test("a scheduled mail whose send never started is looked at again and goes out once", async () => {
  const { row, sends, told, tries } = await meeting(
    ["never", "never"],
    ({ status }) => status === "sent"
  );
  assert.equal(row.may_have_gone_out, false);
  assert.equal(row.message_id, "m10");
  assert.deepEqual({ sends, told, tries }, { sends: 1, told: [], tries: 3 });
});

/** One scheduled mail while connect, just restarted, does not know Gmail at each of these steps. */
const whileUnknown = async (
  unknownAt: readonly number[],
  until: (row: Scheduled) => boolean,
  answer: (request: Sent) => Answer = (request) =>
    isSend(request) ? ok({ id: "m10", threadId: "t9" }) : DRAFT
) => {
  const steps: string[] = [];
  const ended = await scheduled(answer, until, {
    knowsNoGmail: (request) => {
      if (!isSend(request) && !isLook(request)) {
        return false;
      }
      steps.push(isSend(request) ? "send" : "look");
      return unknownAt.includes(steps.length);
    },
  });
  return { ...ended, steps };
};

test.each([
  ["the look at the draft", [1], ["look", "look", "send"]],
  ["the send", [2], ["look", "send", "look", "send"]],
  [
    "both, one after the other",
    [1, 3],
    ["look", "look", "send", "look", "send"],
  ],
] as const)(
  "a scheduled mail for which connect did not know Gmail yet at %s is looked at again and goes out once",
  async (_, unknownAt, expected) => {
    const { row, sends, steps, told } = await whileUnknown(
      unknownAt,
      ({ status }) => status === "sent"
    );
    assert.deepEqual(steps, expected);
    assert.equal(row.may_have_gone_out, false);
    assert.deepEqual({ sends, told }, { sends: 1, told: [] });
  }
);

test.each(["no_gmail", "unknown"] as const)(
  "a scheduled mail for which connect could not say the way at first goes out once (%s)",
  async (at_first) => {
    // Every answer from the mail's time on, for as long as the first try and a bit of the second.
    let from = 0;
    let answers = 0;
    const { row, sends, told } = await scheduled(
      (request) =>
        isSend(request) ? ok({ id: "m10", threadId: "t9" }) : DRAFT,
      ({ status }) => status === "sent",
      {
        onScheduled: () => {
          from = answers;
        },
        wayAt: (nth) => {
          answers = nth;
          return from > 0 && nth > from && nth <= from + 3
            ? at_first
            : undefined;
        },
      }
    );
    assert.equal(row.may_have_gone_out, false);
    assert.deepEqual({ sends, told }, { sends: 1, told: [] });
  }
);

test("one for which connect never knows Gmail did not go out, and the person is told so", async () => {
  const { row, sends, told } = await whileUnknown(
    Array.from({ length: 20 }, (_, at) => at + 1),
    isTold
  );
  assert.equal(row.status, "failed");
  assert.equal(row.failure, "ServiceUnavailable");
  assert.equal(row.may_have_gone_out, false);
  assert.equal(sends, 0);
  assert.equal(told[0]?.title, "A scheduled mail was not sent");
});

test("a send that lost its answer is not made again though connect does not know Gmail at the look after it", async () => {
  // The look, the send, and the first look after it.
  let isAsked = false;
  const { row, sends, steps } = await whileUnknown(
    [3],
    ({ status }) => status === "sent",
    (request) => {
      if (isSend(request)) {
        isAsked = true;
        return BUSY;
      }
      return isAsked ? GONE : DRAFT;
    }
  );
  assert.deepEqual(steps, ["look", "send", "look", "look"]);
  assert.equal(row.may_have_gone_out, false);
  assert.equal(sends, 1);
});

test("a draft changed before the next try of a scheduled mail does not go out", async () => {
  const { row, sends, told, tries } = await meeting(
    ["never"],
    isTold,
    ok(draftOf({ message: "m11", text: "Changed" }))
  );
  assert.equal(row.status, "changed");
  assert.deepEqual({ sends, tries }, { sends: 0, tries: 1 });
  assert.match(told[0]?.details ?? "", /its draft changed after you approved/u);
});

test.each([
  ["never", 5],
  // Made again, it would not fit either.
  ["unfit", 1],
] as const)(
  "a scheduled mail that can never be started (%s) did not go out, and the person is told so",
  async (meets, most) => {
    const { row, sends, told, tries } = await meeting(
      Array.from({ length: 20 }, () => meets),
      isTold
    );
    assert.equal(row.status, "failed");
    assert.equal(row.may_have_gone_out, false);
    assert.deepEqual({ sends, tries }, { sends: 0, tries: most });
    assert.equal(told[0]?.title, "A scheduled mail was not sent");
  }
);

test("a scheduled mail for which connect found nobody at Gmail did not go out, and is not sent again by itself", async () => {
  let tries = 0;
  const { row, sends, told } = await scheduled(() => DRAFT, isTold, {
    findsNobody: (request) => {
      if (!isSend(request)) {
        return false;
      }
      tries += 1;
      return true;
    },
  });
  assert.equal(row.status, "failed");
  assert.equal(row.may_have_gone_out, false);
  assert.deepEqual({ sends, tries }, { sends: 0, tries: 1 });
  assert.equal(told[0]?.title, "A scheduled mail was not sent");
  assert.match(
    told[0]?.details ?? "",
    /Gmail could not be reached.*The draft is still in Gmail/u
  );
});

test.each([
  ["lost its answer", "lost", 1],
  ["did not start further in than connect", "further", 0],
] as const)(
  "a scheduled mail whose send %s is not sent again, and may have gone out",
  async (_, meets, reached) => {
    const { row, sends, told, tries } = await meeting([meets], isTold);
    assert.equal(row.status, "failed");
    assert.equal(row.may_have_gone_out, true);
    assert.deepEqual({ sends, tries }, { sends: reached, tries: 1 });
    assert.equal(told[0]?.title, "A scheduled mail may have gone out");
  }
);

test("a run replayed after a crash mid-send only looks at the draft", async () => {
  // An earlier run asked Gmail once and died before it could record the answer.
  for (const early of [{ send_attempts: 1 }, { may_have_gone_out: true }]) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other.
    const out = await scheduled(
      () => GONE,
      ({ status }) => status === "sent",
      { early }
    );
    assert.equal(out.sends, 0);
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other.
    const unknown = await scheduled(() => DRAFT, isTold, { early });
    assert.equal(unknown.sends, 0);
    assert.equal(unknown.told[0]?.title, "A scheduled mail may have gone out");
  }
});

test("Gmail asking to slow down sent nothing, so it is sent a little later", async () => {
  let asked = 0;
  const { row, sends } = await scheduled(
    (request) => {
      if (!isSend(request)) {
        return DRAFT;
      }
      asked += 1;
      return asked === 1
        ? refused(429, "Too many")
        : ok({ id: "m9", threadId: "t9" });
    },
    ({ status }) => status === "sent"
  );
  assert.equal(sends, 2);
  assert.equal(row.message_id, "m9");
});

test("a mail Gmail was never asked to send did not go out", async () => {
  const { row, sends, told } = await scheduled(() => BUSY, isTold);
  assert.equal(row.may_have_gone_out, false);
  assert.equal(sends, 0);
  assert.match(told[0]?.details ?? "", /Gmail could not be reached/u);
});

/** A mail due while connect refuses the account, whose record then says this; what the person is told. */
const whileRefused = async (
  record: Parameters<ReturnType<typeof connectAccounts>["change"]>[1],
  options: (
    connected: ReturnType<typeof connectAccounts>
  ) => Options = () => ({})
) => {
  const connected = connectAccounts("gmail", "google");
  connected.add("work");
  let isRefused = false;
  const { row, sends, told } = await scheduled(() => DRAFT, isTold, {
    connected,
    isSignedOut: () => isRefused,
    onScheduled: () => {
      isRefused = true;
      connected.change("work", record);
    },
    ...options(connected),
  });
  assert.equal(row.failure, "SignInRequired");
  assert.equal(sends, 0);
  return told.map(({ details = "" }) => details);
};

const SIGN_IN = /needs you to sign in again/u;
const TURN_ON =
  /Gmail is turned off for that account\. Turn it on under What it may do/u;
const EITHER =
  /Gmail could not be used for that account when the mail was due/u;

test("the person is told to sign in again only where that is what the account needs", async () => {
  for (const [record, says] of [
    [{ status: "needs_sign_in" }, SIGN_IN],
    [{ services: ["google-drive"] }, TURN_ON],
    // Turned off is what keeps Gmail from it, whatever else the account needs.
    [{ services: [], status: "needs_sign_in" }, TURN_ON],
    [{}, EITHER],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other.
    const [why = "", ...more] = await whileRefused(record);
    assert.deepEqual(more, []);
    assert.deepEqual(
      [SIGN_IN, TURN_ON, EITHER].filter((each) => each.test(why)),
      [says],
      why
    );
    assert.match(why, /The draft is still in Gmail/u);
  }
});

test("a notice given again says how the account stands by then, or what is true either way", async () => {
  const away = { _tag: "NowhereToTell", reason: "no chat" };
  for (const next of [
    (connected: ReturnType<typeof connectAccounts>) => {
      connected.change("work", { services: ["gmail"] });
    },
    (connected: ReturnType<typeof connectAccounts>) => {
      connected.setAway(true);
    },
    (connected: ReturnType<typeof connectAccounts>) => {
      connected.setRegistered(false);
    },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other.
    const [first = "", second = "", ...more] = await whileRefused(
      { services: [] },
      (connected) => ({
        refusesNotice: (before) => {
          if (before > 0) {
            return;
          }
          next(connected);
          return noticeFailure(away);
        },
      })
    );
    assert.match(first, TURN_ON);
    assert.match(second, EITHER);
    assert.deepEqual(more, []);
  }
});

test("a notice that did not arrive is given again until it does", async () => {
  for (const why of [
    { _tag: "BackendUnavailable", backend: "chat", reason: "away" },
    { _tag: "OutcomeUnknown", backend: "chat", reason: "no answer" },
    { _tag: "NowhereToTell", reason: "no chat" },
    {
      _tag: "TooFast",
      account: "me",
      network: "chat",
      retry_after_seconds: 0,
    },
  ].map((each) => noticeFailure(each))) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other.
    const { row, told } = await scheduled(
      (request) => (isSend(request) ? refused(400, "Invalid To") : DRAFT),
      isTold,
      { refusesNotice: (before) => (before < 2 ? why : undefined) }
    );
    assert.equal(row.status, "failed");
    assert.equal(told.length, 3, why._tag);
    assert.equal(new Set(told.map((each) => each.deliveryId)).size, 1);
    assert.match(told[0]?.details ?? "", /because Gmail refused it/u);
  }
});

test("a notice that notify has is given once, whether it still tries, gave up or cannot say", async () => {
  for (const _tag of [
    "DeliveryPending",
    "DeliveryExpired",
    "DeliveryUnknown",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other.
    const { told } = await scheduled(
      (request) => (isSend(request) ? refused(400, "Invalid To") : DRAFT),
      isTold,
      { refusesNotice: () => noticeFailure({ _tag }) }
    );
    assert.equal(told.length, 1, _tag);
    // What a locked screen shows names no account.
    assert.doesNotMatch(`${told[0]?.title} ${told[0]?.body}`, /account/u);
  }
});

test("a state that was away while a mail was sent leaves no send without its end", async () => {
  let awaySince = 0;
  const { row, sends } = await scheduled(
    (request) => {
      if (isSend(request)) {
        awaySince = Date.now();
        return ok({ id: "m9", threadId: "t9" });
      }
      return DRAFT;
    },
    ({ status }) => status === "sent",
    {
      // Longer than one call of the worker's own waits for it.
      isStateAway: () => Date.now() - awaySince < 5500,
    }
  );
  assert.equal(row.message_id, "m9");
  assert.equal(sends, 1);
});
