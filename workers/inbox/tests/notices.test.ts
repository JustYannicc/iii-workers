import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { deliveryStatus, notices as standing } from "notify/contracts";
import { onTestFinished, test, vi } from "vitest";

import { notices } from "../src/contracts.ts";
import type { PhoneState } from "../src/contracts.ts";
import { noticesLive } from "../src/notices.ts";
import { phoneAlertWarning } from "../ui/src/delivery-warning.ts";
import type { PhoneAlertWarning } from "../ui/src/delivery-warning.ts";
import { deviceNote, linkHost, senderName } from "../ui/src/notice-words.ts";

const clear = {
  state: "read",
  pending: 0,
  retrying: 0,
  unknown: 0,
  expired: 0,
  storageFailure: false,
} as const;
const one = "An alert didn't reach your phone";
const many = "Some alerts didn't reach your phone";
const incomplete =
  "iii couldn't save or check some alerts. Some may be missing.";
const action =
  "If a call is still waiting, open the approvals page on your phone.";

const cases = [
  {
    name: "all clear",
    input: clear,
    expected: undefined,
  },
  {
    name: "no device",
    input: { state: "off" },
    expected: undefined,
  },
  {
    name: "one automatic retry",
    input: { ...clear, pending: 1, retrying: 1 },
    expected: {
      title: one,
      lines: ["1 couldn't be sent yet. iii keeps trying.", action],
    },
  },
  {
    name: "one refusal without automatic retry",
    input: { ...clear, pending: 1 },
    expected: { title: one, lines: ["1 couldn't be sent yet.", action] },
  },
  {
    name: "only the retrying subset gets a promise",
    input: { ...clear, pending: 3, retrying: 2 },
    expected: {
      title: many,
      lines: [
        "2 couldn't be sent yet. iii keeps trying.",
        "1 couldn't be sent yet.",
        action,
      ],
    },
  },
  {
    name: "one lost reply",
    input: { ...clear, unknown: 1 },
    expected: {
      title: "A phone alert may not have arrived",
      lines: ["1 may not have arrived.", action],
    },
  },
  {
    name: "several lost replies",
    input: { ...clear, unknown: 2 },
    expected: {
      title: "Some phone alerts may not have arrived",
      lines: ["2 may not have arrived.", action],
    },
  },
  {
    name: "expired",
    input: { ...clear, expired: 1 },
    expected: {
      title: one,
      lines: ["1 couldn't be sent within a day. iii stopped trying.", action],
    },
  },
  {
    name: "pending and uncertain",
    input: { ...clear, pending: 3, retrying: 3, unknown: 2 },
    expected: {
      title: many,
      lines: [
        "3 couldn't be sent yet. iii keeps trying.",
        "2 may not have arrived.",
        action,
      ],
    },
  },
  {
    name: "mixed counts",
    input: { ...clear, pending: 4, retrying: 1, unknown: 2, expired: 5 },
    expected: {
      title: many,
      lines: [
        "1 couldn't be sent yet. iii keeps trying.",
        "3 couldn't be sent yet.",
        "2 may not have arrived.",
        "5 couldn't be sent within a day. iii stopped trying.",
        action,
      ],
    },
  },
  {
    name: "storage failure without known counts",
    input: { ...clear, storageFailure: true },
    expected: {
      title: "Phone alert records incomplete",
      lines: [incomplete, action],
    },
  },
  {
    name: "storage failure with counts, no retry promise from stale data",
    input: {
      ...clear,
      pending: 2,
      retrying: 1,
      unknown: 1,
      storageFailure: true,
    },
    expected: {
      title: many,
      lines: [
        incomplete,
        "2 couldn't be sent yet.",
        "1 may not have arrived.",
        action,
      ],
    },
  },
  {
    name: "unavailable",
    input: { state: "unavailable" },
    expected: {
      title: "Phone alert status unavailable",
      lines: ["iii couldn't check whether alerts were sent.", action],
    },
  },
] as const satisfies readonly {
  name: string;
  input: PhoneState;
  expected: PhoneAlertWarning | undefined;
}[];

test.each(cases)("the page's warning: $name", ({ expected, input }) => {
  assert.deepEqual(phoneAlertWarning(input), expected);
});

const told = {
  at: 1000,
  body: "Sign in again in iii, under Connections.",
  details: "Desk (ada) needs you.",
  device: "failed",
  from: "connect",
  id: "one",
  links: [],
  title: "Desk needs you",
} as const;
const counts = {
  expired: 1,
  oldest: 1000,
  pending: 0,
  retry: null,
  retrying: 0,
  storageFailure: false,
  unknown: 0,
};

/** What the page gets, with notify there, there without a device, or away. */
const read = async (
  notify: "away" | "chat" | "device",
  caller = "browser:tab"
) => {
  const device = notify === "device";
  const standins = serve(
    implement(standing, () =>
      Effect.succeed({ left_out: 2, notices: device ? [told] : [] })
    ),
    implement(deliveryStatus, () => Effect.succeed({ ...counts, device }))
  );
  const layer = serve(noticesLive).pipe(
    Layer.provideMerge(notify === "away" ? Layer.empty : standins),
    Layer.provideMerge(testLayer({ caller: { worker: caller }, name: "inbox" }))
  );
  return await Effect.runPromise(
    call(notices, {}).pipe(Effect.result, Effect.provide(layer))
  );
};

test("the console page gets each notice whole, and whether it reached the phone", async () => {
  const result = await read("device");
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { oldest: _oldest, retry: _retry, ...only } = counts;
  assert.deepEqual(result.success, {
    leftOut: 2,
    notices: [told],
    phone: { ...only, state: "read" },
  });
});

const phoneOf = async (notify: "away" | "chat") => {
  const result = await read(notify);
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

test("without a device there is nothing to warn of, and a notify that is away is said only where there is one", async () => {
  assert.deepEqual(await phoneOf("chat"), {
    leftOut: 2,
    notices: [],
    phone: { state: "off" },
  });
  assert.deepEqual(await phoneOf("away"), {
    leftOut: 0,
    phone: { state: "off" },
  });
  vi.stubEnv("NOTIFY_BACKEND", "ntfy");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  assert.deepEqual(await phoneOf("away"), {
    leftOut: 0,
    phone: { state: "unavailable" },
  });
});

test("an agent does not get them", async () => {
  for (const caller of ["harness", "mcp-server", "someone"]) {
    // oxlint-disable-next-line no-await-in-loop -- one worker after the other.
    const result = await read("device", caller);
    assert.equal(result._tag, "Failure", caller);
  }
});

test("the page names who told, and where a link leads whatever its label says", () => {
  assert.equal(senderName("connect"), "Connections");
  assert.equal(senderName("gmail"), "Gmail");
  assert.equal(senderName("something-new"), "something-new");
  assert.equal(linkHost("https://example.org/a?b=c"), "example.org");
  assert.equal(deviceNote("sent"), undefined);
  assert.equal(deviceNote("failed"), "Didn’t reach your phone");
});
