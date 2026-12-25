import assert from "node:assert/strict";

import { test } from "vitest";

import type {
  Reset,
  ResetHolder,
  ResetResult,
} from "../src/resets-contract.ts";
import {
  dayText,
  outcomeText,
  question,
  refusedText,
  resetText,
  timeText,
  unansweredText,
  unknownText,
} from "../ui/src/resets.ts";

const UNTIL = "2026-12-23T13:46:00Z";
const reset = (fields: Partial<Reset> = {}): Reset => ({
  batches: [{ left: 2, until: UNTIL }],
  left: 2,
  refills: "week",
  ...fields,
});

test("a date is day first and a time has 24 hours, in the reader's time zone", () => {
  assert.equal(dayText(UNTIL, "Europe/Berlin"), "23.12.2026, 14:46");
  assert.equal(dayText(UNTIL, "America/New_York"), "23.12.2026, 08:46");
  assert.equal(timeText("2026-12-23T23:05:00Z", "UTC"), "23:05");
});

test("a line says how many, which limit and until when", () => {
  const until = dayText(UNTIL);
  assert.equal(
    resetText(reset(), "claude"),
    `2 resets · each refills the weekly limit · until ${until}`
  );
  assert.equal(
    resetText(reset({ refills: "not_stated" }), "claude"),
    `2 resets · Claude does not say which limits it refills · until ${until}`
  );
  assert.equal(
    resetText(
      reset({
        batches: [{ left: 1, until: UNTIL }, { left: 1 }],
        blocked: "paused",
        refills: "both",
      }),
      "codex"
    ),
    `2 resets · each refills the 5-hour and the weekly limit · 1 until ${until}, 1 no end date · paused by OpenAI`
  );
});

const READ = "2026-12-23T12:00:00Z";
type Windows = NonNullable<ResetResult["limits"]>["windows"];
const ask = (
  given: Reset,
  windows: Windows | undefined,
  provider: "claude" | "codex" = "claude"
) =>
  question({ label: `${provider}-work` }, given, {
    index: "aaaaaa1111111111",
    provider,
    ...(windows && { limits: { observedAt: READ, signals: {}, windows } }),
  });
const five = { name: "5h", resetsAt: UNTIL, usedPercent: 40 };
const week = { name: "7d", resetsAt: UNTIL, usedPercent: 88 };

test("the question says the account, what it refills, how much is left, when it refills anyway, that it is final and how many remain", () => {
  assert.deepEqual(ask(reset(), [five, week]), {
    lines: [
      "Claude account claude-work (aaaaaa).",
      "It refills the weekly limit now. The week still refills at its usual time too.",
      `Weekly limit: 12% left now, refills by itself ${dayText(UNTIL)}.`,
      `Unused, it ends ${dayText(UNTIL)}.`,
      "This cannot be undone. Left of this kind afterwards: 1.",
    ],
    title: "Use a limit reset on claude-work (aaaaaa)?",
  });
  assert.deepEqual(
    ask(reset({ refills: "both" }), [five, week]).lines.slice(2, 4),
    [
      `5-hour limit: 60% left now, refills by itself ${dayText(UNTIL)}.`,
      `Weekly limit: 12% left now, refills by itself ${dayText(UNTIL)}.`,
    ]
  );
});

test("one reset is not a plural, and the vendor's own words stand in for limits it does not name", () => {
  const until = dayText(UNTIL);
  const one = { batches: [{ left: 1, until: UNTIL }], left: 1 };
  assert.equal(
    resetText(reset({ ...one, refills: "fable" }), "claude"),
    `1 reset · gives back Fable’s use of the week and refills any 5-hour limit · until ${until}`
  );
  assert.equal(
    resetText(
      reset({ ...one, refills: "not_stated", says: "Reset your usage" }),
      "codex"
    ),
    `1 reset · OpenAI says: “Reset your usage” · until ${until}`
  );
});

test("only a Claude reset of the week says that the usual refill stays", () => {
  const usual = /usual time/u;
  for (const refills of ["both", "fable", "week"] as const) {
    assert.match(ask(reset({ refills }), [week]).lines[1] ?? "", usual);
  }
  assert.doesNotMatch(
    ask(reset({ refills: "five_hour" }), [five]).lines[1] ?? "",
    usual
  );
  // OpenAI says nothing of the kind, whatever a credit of its turns out to refill.
  assert.doesNotMatch(ask(reset(), [week], "codex").lines[1] ?? "", usual);
});

test("with several ends the question says which reset it would use", () => {
  const batches = [
    { left: 1, until: UNTIL },
    { left: 1, until: "2026-12-30T13:46:00Z" },
  ];
  assert.ok(
    ask(reset({ batches }), [week]).lines.includes(
      `Of the 2, this uses the one that ends first. Unused, it ends ${dayText(UNTIL)}.`
    )
  );
});

const codexLines = (...batches: Reset["batches"]) =>
  ask(reset({ batches, refills: "not_stated" }), [week], "codex").lines;

test("no reset is said to end first when none does", () => {
  const none = codexLines({ left: 1 }, { left: 1 });
  assert.ok(none.includes("OpenAI gives no end date for it."));
  const same = codexLines({ left: 1, until: UNTIL }, { left: 1, until: UNTIL });
  assert.ok(same.includes(`Unused, it ends ${dayText(UNTIL)}.`));
  const one = codexLines({ left: 1, until: UNTIL }, { left: 1 });
  assert.ok(
    one.includes(
      `Of the 2, this uses the one that ends first. Unused, it ends ${dayText(UNTIL)}.`
    )
  );
});

const second = (windows: Windows | undefined) => ask(reset(), windows).lines[2];

test("a figure that is not known is said to be unknown, each on its own", () => {
  const none =
    "Weekly limit: how much is left now is unknown, when it refills by itself is unknown.";
  assert.equal(second(undefined), none);
  assert.equal(second([five]), none);
  assert.equal(
    second([{ name: "7d", usedPercent: 88 }]),
    "Weekly limit: 12% left now, when it refills by itself is unknown."
  );
  assert.equal(
    second([{ name: "7d", resetsAt: UNTIL }]),
    `Weekly limit: how much is left now is unknown, refills by itself ${dayText(UNTIL)}.`
  );
});

test.each([
  { left: "100%", usedPercent: 0 },
  { left: "99%", usedPercent: 0.4 },
  { left: "39%", usedPercent: 61 },
  { left: "1%", usedPercent: 99 },
  { left: "<1%", usedPercent: 99.6 },
  { left: "0%", usedPercent: 100 },
  { left: "0%", usedPercent: 104 },
])(
  "with $usedPercent percent used the question says $left left: never more than there is, nor none while a little is",
  ({ left, usedPercent }) => {
    assert.equal(
      second([{ name: "7d", usedPercent }]),
      `Weekly limit: ${left} left now, when it refills by itself is unknown.`
    );
  }
);

test("a Fable reset shows Fable's own week too, and an unstated one every limit there is", () => {
  const fable = { name: "7d_Fable", resetsAt: UNTIL, usedPercent: 70 };
  assert.deepEqual(
    ask(reset({ refills: "fable" }), [five, week, fable])
      .lines.slice(2, 5)
      .map((line) => line.split(" left")[0]),
    ["Weekly (Fable) limit: 30%", "Weekly limit: 12%", "5-hour limit: 60%"]
  );
  assert.match(
    ask(reset({ refills: "fable" }), [five]).lines[1] ?? "",
    /refills the 5-hour limit, if the account has one/u
  );
  assert.match(
    ask(reset({ refills: "fable" }), [five, week]).lines[2] ?? "",
    /^Weekly \(Fable\) limit: how much is left now is unknown/u
  );
  const unstated = reset({
    left: 1,
    refills: "not_stated",
    says: "Reset your current usage limits",
  });
  const codex = { ...week, name: "primary", windowMinutes: 10_080 };
  assert.deepEqual(ask(unstated, [codex], "codex").lines, [
    "Codex account codex-work (aaaaaa).",
    "OpenAI does not state which limits it refills. It says: “Reset your current usage limits”.",
    `Weekly limit: 12% left now, refills by itself ${dayText(UNTIL)}.`,
    `Unused, it ends ${dayText(UNTIL)}.`,
    "This cannot be undone. Left of this kind afterwards: none.",
  ]);
  assert.equal(
    ask(unstated, undefined, "codex").lines[2],
    "How much of its limits is left now and when they refill by themselves is unknown."
  );
});

const whose = (holder: ResetHolder, index: string) =>
  question(holder, reset(), { index, provider: "claude" }).lines[0];

test("on a shared screen the question names the account by its tag alone", () => {
  const holder = {
    email: "me@example.com",
    label: "claude-bbbbbb",
    organization: "Example",
    plan: "default_claude_max_20x",
  };
  const entry = { index: "bbbbbb2222222222", provider: "claude" } as const;
  const { lines, title } = question(holder, reset(), entry, true);
  assert.equal(title, "Use a limit reset on claude-bbbbbb?");
  assert.equal(lines[0], "Claude account Max 20x · claude-bbbbbb.");
  assert.equal(
    question(holder, reset(), entry).title,
    "Use a limit reset on me@example.com, claude-bbbbbb?"
  );
});

test("the question tells two accounts with one address apart, by plan, organization and tag", () => {
  const email = "me@example.com";
  assert.equal(
    whose(
      {
        email,
        label: "claude-bbbbbb",
        organization: "Example",
        plan: "default_claude_max_20x",
      },
      "bbbbbb2222222222"
    ),
    "Claude account me@example.com · Max 20x · organization “Example” · claude-bbbbbb."
  );
  assert.equal(
    whose({ email, label: "work" }, "cccccc3333333333"),
    "Claude account me@example.com · work (cccccc)."
  );
  // One label given twice, no address: the index still tells them apart.
  assert.notEqual(
    whose({ label: "work" }, "bbbbbb2222222222"),
    whose({ label: "work" }, "cccccc3333333333")
  );
});

test("only an answer that settles it says this press used nothing", () => {
  const nothing: Record<ResetResult["outcome"], boolean> = {
    already_used: false,
    cooldown: true,
    no_answer: false,
    not_allowed: true,
    not_needed: true,
    not_offered: true,
    not_sent: true,
    rate_limited: true,
    reset: false,
    signed_out: true,
  };
  for (const outcome of [
    "already_used",
    "cooldown",
    "no_answer",
    "not_allowed",
    "not_needed",
    "not_offered",
    "not_sent",
    "rate_limited",
    "reset",
    "signed_out",
  ] as const) {
    const text = outcomeText({ outcome, provider: "claude" });
    assert.equal(
      text.startsWith("This press used nothing"),
      nothing[outcome],
      text
    );
  }
  assert.equal(
    outcomeText({ earlier: UNTIL, outcome: "cooldown", provider: "claude" }),
    `This press used nothing: Claude wants a pause between resets. Try later. An earlier one, sent ${dayText(UNTIL)}, got no answer and may have been used.`
  );
  assert.match(
    outcomeText({ outcome: "no_answer", provider: "codex" }),
    /may have been used/u
  );
  assert.match(
    outcomeText({
      outcome: "reset",
      provider: "codex",
      warning: "cooldown_not_cleared",
    }),
    /paused for a while/u
  );
});

test("unknown, refused and unanswered each say why", () => {
  assert.equal(
    unknownText({
      index: "a",
      provider: "claude",
      reason: "no_organization",
      state: "unknown",
    }),
    "Unknown: Claude did not say which organization the account belongs to."
  );
  assert.equal(
    refusedText({ reason: "account_changed" }),
    "Nothing was sent: another account is behind this row now."
  );
  assert.match(
    unansweredText({ at: UNTIL, heldUntil: "2026-12-23T13:49:00Z" }),
    /until then none can be used/u
  );
  assert.match(
    unansweredText({ at: UNTIL }),
    /compare it before you use another/u
  );
});
