// The guest's actions and check-in, on luma.com's own pages through web-sessions. An action runs
// twice: luma::prepare goes as far as what the person is to approve and keeps a quote; the action's own
// function spends that quote only on the person's recorded allow of that very call, then runs
// the same steps again, which web-sessions lets act only while the page still shows what was
// approved. Nothing here sees the session, a cookie or a card.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { quotes } from "person-approval";
import type { ApprovalSpec, PersonApproved } from "person-approval";

import {
  accountSettings,
  buy,
  cancelRegistration,
  checkIn,
  follow,
  NotPossible,
  OutcomeUnknown,
  prepare,
  register,
  unfollow,
  UnexpectedPage,
} from "./contracts.ts";
import type { Action } from "./contracts.ts";
import {
  ACTIONS,
  actionSteps,
  AFTER,
  centsOf,
  PlanSchema,
  PREVIEW,
  totalText,
} from "./pages.ts";
import type { Plan, ASKED } from "./pages.ts";
import { actOn, parse, runOn, Said, said, who } from "./run.ts";
import { settings } from "./settings.ts";

/** Quotes for actions, in a state scope of their own, good for the quoteMinutes setting. */
export const store = quotes({
  minutes: settings.get.pipe(Effect.map(({ quoteMinutes }) => quoteMinutes)),
  scope: "luma-quotes",
});

/** Which function spends a quote for which action. */
const SPEND: Readonly<Record<Action, { readonly id: string }>> = {
  buy,
  cancel: cancelRegistration,
  "check-in": checkIn,
  follow,
  register,
  unfollow,
};

/** What a quote keeps for its action: the steps' plan and the preview's digest, signed with it. */
const Kept = Schema.fromJsonString(
  Schema.Struct({
    plan: PlanSchema,
    previews: Schema.Record(Schema.String, Schema.String),
  })
);
const decodeKept = Schema.decodeUnknownEffect(Kept);
const encodeKept = Schema.encodeSync(Kept);

/** What a preview read: each field's text, or nothing. */
const PreviewRead = Schema.Struct({
  [PREVIEW]: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(Schema.String))
  ),
});
/** What the page says after acting. */
const AfterRead = Schema.Struct({
  [AFTER]: Schema.optionalKey(Schema.Struct({ text: Said })),
});

/** What the person approves: the page's words, and from the call what the page cannot show. */
const showsOf = (seen: Readonly<Record<string, string | null>>, plan: Plan) => {
  const asked: Readonly<Record<(typeof ASKED)[number], string | undefined>> = {
    answers:
      plan.answers === undefined || plan.answers.length === 0
        ? undefined
        : plan.answers.map((a) => `${a.label}: ${a.value}`).join("; "),
    // Which event or calendar, so a lookalike with the same title cannot pass.
    calendar_id: plan.calendar_id,
    event_id: plan.event_id,
    guest: plan.guest,
    quantity: plan.quantity === undefined ? undefined : String(plan.quantity),
    total: undefined,
  };
  const pairs = [...Object.entries(seen), ...Object.entries(asked)].flatMap(
    ([key, value]) => {
      const text = said(value);
      return text === null ? [] : [[key, text] as const];
    }
  );
  return Object.fromEntries(pairs);
};

export const prepareLive = implement(prepare, ({ account, ...plan }) =>
  Effect.gen(function* preparing() {
    (yield* EvlogLogger).set({ luma: { action: plan.action } });
    const ran = yield* runOn({
      ...who(account),
      // web-sessions' old path (legacy), until this worker moves to its approvedWrite.
      intent: {
        legacy: true,
        write: `${plan.action} on ${plan.event_id ?? plan.calendar_id ?? ""}`,
      },
      steps: actionSteps(plan),
    });
    const digests = ran.previews;
    if (ran.stopped !== "preview" || digests?.[PREVIEW] === undefined) {
      return yield* new UnexpectedPage({ what: "what the person approves" });
    }
    const read = yield* parse(
      PreviewRead,
      "what the person approves"
    )(ran.results);
    const shows = showsOf(read[PREVIEW] ?? {}, plan);
    const refusal = ACTIONS[plan.action].refuses?.(shows);
    if (refusal !== undefined) {
      return yield* new UnexpectedPage({ what: refusal });
    }
    let total = 0;
    let kept: Plan = plan;
    if (plan.action === "buy") {
      // The total, and how checkout must show it before the click that pays.
      total = (centsOf(shows.price ?? "") ?? 0) * (plan.quantity ?? 1);
      shows.total = totalText(shows.price ?? "", total);
      kept = { ...plan, charge: shows.total };
    }
    const { expires, quote } = yield* store.offer({
      account,
      kept: { run: encodeKept({ plan: kept, previews: digests }) },
      shown: { shows },
      spec: SPEND[plan.action],
      total,
    });
    return { action: plan.action, expires, quote, shows, total };
  })
);

/**
 * Once the quote is spent (the person allowed this very call; see store.spend), run its steps
 * again, acting only while the page still shows what was approved.
 */
const act = (
  input: {
    readonly account?: string | undefined;
    readonly shows: Readonly<Record<string, string>>;
  },
  kept: Readonly<Record<string, string>>,
  proof: PersonApproved<ApprovalSpec>
) =>
  Effect.gen(function* acting() {
    const { plan, previews } = yield* decodeKept(kept.run ?? "").pipe(
      Effect.orDie
    );
    (yield* EvlogLogger).set({ luma: { action: plan.action } });
    const { results } = yield* actOn({
      ...who(input.account),
      intent: {
        approved: previews,
        legacy: true,
        proof,
        write: ACTIONS[plan.action].sentence(input.shows),
      },
      steps: actionSteps(plan),
    }).pipe(
      // Sent, and no answer: it may have happened. Never "unavailable", which says it did not.
      Effect.catchTag("CallFailed", ({ message }) =>
        Effect.fail(
          new OutcomeUnknown({ action: plan.action, reason: message })
        )
      )
    );
    const after = yield* parse(
      AfterRead,
      "what the page says afterwards"
    )(results);
    const says = said(after[AFTER]?.text);
    return {
      done: says !== null && ACTIONS[plan.action].took(input.shows, says),
      page_says: says,
    };
  });

// Each spends its quote first, before anything else: store.spend checks the person's allow of this
// very call, and that the quote and the words given are the ones prepared for this function and
// sign-in.
export const registerLive = implement(register, (input) =>
  Effect.gen(function* registering() {
    const { approval, kept } = yield* store.spend(register, input, input);
    return yield* act(input, kept, approval);
  })
);

export const buyLive = implement(buy, (input) =>
  Effect.gen(function* buying() {
    const { approval, kept } = yield* store.spend(buy, input, input);
    return yield* act(input, kept, approval);
  })
);

export const cancelRegistrationLive = implement(cancelRegistration, (input) =>
  Effect.gen(function* cancelling() {
    const { approval, kept } = yield* store.spend(
      cancelRegistration,
      input,
      input
    );
    return yield* act(input, kept, approval);
  })
);

export const followLive = implement(follow, (input) =>
  Effect.gen(function* following() {
    const { approval, kept } = yield* store.spend(follow, input, input);
    return yield* act(input, kept, approval);
  })
);

export const unfollowLive = implement(unfollow, (input) =>
  Effect.gen(function* unfollowing() {
    const { approval, kept } = yield* store.spend(unfollow, input, input);
    return yield* act(input, kept, approval);
  })
);

export const checkInLive = implement(checkIn, (input) =>
  Effect.gen(function* checkingIn() {
    const { approval, kept } = yield* store.spend(checkIn, input, input);
    return yield* act(input, kept, approval);
  })
);

export const accountSettingsLive = implement(accountSettings, ({ what }) =>
  Effect.gen(function* notPossible() {
    (yield* EvlogLogger).set({ not_possible: what });
    return yield* new NotPossible({
      capability: `Changing the account's ${what === "delete" ? "existence" : what}`,
      reason:
        "it changes or hands over the Luma account itself, which only the person does, in Luma's settings (luma.com/settings).",
    });
  })
);
