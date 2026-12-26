// The guest's actions and check-in, on luma.com's own pages through web-sessions. An action runs
// twice: luma::prepare runs its steps up to the one that acts, keeps a quote and returns what the
// page showed; the action's own function spends that quote only on the person's recorded allow of
// that very call, then builds the write from the facts the person approved (its own arguments,
// through web-sessions' approvedWrite) and runs the same steps again, which web-sessions lets act
// only while the page shows exactly those facts right before the step that acts. Nothing here sees
// the session, a cookie or a card.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement, neverLanded } from "iii-effect";
import { quotes, refusing } from "person-approval";
import type { ApprovalSpec, PersonApproved } from "person-approval";
import { run, SiteUnavailable } from "web-sessions/contracts";
import type { MaybeDone, Step } from "web-sessions/site";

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
  Shown,
  unfollow,
  UnexpectedPage,
} from "./contracts.ts";
import type { Action } from "./contracts.ts";
import {
  ACTIONS,
  actionSteps,
  AFTER,
  centsOf,
  isOneClick,
  PlanSchema,
  readBackSteps,
  readsFree,
} from "./pages.ts";
import type { After, Plan } from "./pages.ts";
import { readForm } from "./reads.ts";
import { actOn, parse, runOn, Said, said, who } from "./run.ts";
import { settings } from "./settings.ts";
import { fieldsOf } from "./site-lines.ts";
import { luma } from "./site.ts";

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

/** What a quote keeps for its action: the steps' plan, and the sign-in the preview ran as. */
const Kept = Schema.fromJsonString(
  Schema.Struct({ account: Schema.String, plan: PlanSchema })
);
const decodeKept = Schema.decodeUnknownEffect(Kept);
const encodeKept = Schema.encodeSync(Kept);

/** What the page says after acting. */
const AfterRead = Schema.Struct({
  outcomes: Schema.optionalKey(Schema.Array(Schema.Struct({}))),
  [AFTER]: Schema.optionalKey(
    Schema.Struct({ button: Said, status: Said, text: Said, title: Said })
  ),
});

/** What the page says after acting, as the steps' last read found it. */
const pageSays = (results: Parameters<ReturnType<typeof parse>>[0]) =>
  parse(
    AfterRead,
    "what the page says afterwards"
  )(results).pipe(
    Effect.map((read): After => ({
      button: said(read[AFTER]?.button),
      single: read.outcomes?.length === 1,
      status: said(read[AFTER]?.status),
      text: said(read[AFTER]?.text),
      title: said(read[AFTER]?.title),
    }))
  );

/** The fields that name to whom an action goes, or what it pays: the page must show them. */
const termsOf = (steps: readonly Step[]) =>
  steps.flatMap((step) => {
    if (step.do !== "preview") {
      return [];
    }
    return [
      ...(step.recipient === undefined ? [] : [step.recipient]),
      ...(step.total === undefined ? [] : [step.total.amount]),
    ];
  });

/** The name of every preview among an action's steps. */
const previewsOf = (steps: readonly Step[]) =>
  steps.flatMap((step) => (step.do === "preview" ? [step.as] : []));

/** What the call asked for that the page does not show: the person approves it too. */
const askedOf = (plan: Plan) => {
  const answers = (plan.answers ?? []).map((a) => `${a.label}: ${a.value}`);
  const pairs: readonly (readonly [string, string | undefined])[] = [
    ["answers", answers.length === 0 ? undefined : answers.join("; ")],
    ["calendar_id", plan.calendar_id],
    ["event_id", plan.event_id],
    ["guest", plan.guest],
    [
      "quantity",
      plan.quantity === undefined ? undefined : String(plan.quantity),
    ],
  ];
  return Object.fromEntries(
    pairs.flatMap(([key, value]) => (value === undefined ? [] : [[key, value]]))
  );
};

/**
 * For register and buy, read as the person before anything is clicked: the chosen ticket, open
 * and free (register) or paid (buy), and the event's button, so the steps stop unless the page
 * still says the same, and know whether the button registers at once.
 */
const withTicket = (account: string | undefined, plan: Plan) =>
  Effect.gen(function* reading() {
    const form = yield* readForm(who(account), plan.event_id ?? "");
    const ticket = form.ticket_types.find((t) => t.name === plan.ticket);
    const free = readsFree(ticket?.price ?? "");
    if (ticket === undefined || !ticket.available || ticket.price === null) {
      return yield* new UnexpectedPage({
        what: `an open ticket named ${plan.ticket ?? ""}`,
      });
    }
    if (plan.action === "buy") {
      if (free) {
        return yield* new UnexpectedPage({
          what: `a paid ticket named ${plan.ticket ?? ""} (a free one: prepare register)`,
        });
      }
      return { ...plan, button: form.action, price: ticket.price };
    }
    if (!free) {
      return yield* new UnexpectedPage({
        what: "a ticket whose price reads as free (this one may cost money: prepare buy instead)",
      });
    }
    const oneClick = isOneClick(form.action);
    if (oneClick && (plan.answers ?? []).length > 0) {
      return yield* new UnexpectedPage({
        what: "a form of questions (this event registers in one click: leave answers out)",
      });
    }
    return { ...plan, button: form.action, oneClick };
  });

export const prepareLive = implement(prepare, ({ account, ...asked }) =>
  Effect.gen(function* preparing() {
    (yield* EvlogLogger).set({ luma: { action: asked.action } });
    const plan: Plan =
      asked.action === "buy" || asked.action === "register"
        ? yield* withTicket(account, asked)
        : asked;
    const steps = actionSteps(plan);
    // A write with no approval: the steps run up to the one that acts and stop there.
    const ran = yield* runOn({
      ...who(account),
      intent: { write: `Get ${plan.action} ready on luma.com` },
      steps,
    });
    if (ran.stopped !== "preview") {
      return yield* new UnexpectedPage({ what: "what the person approves" });
    }
    const shows = yield* parse(
      Shown,
      "what the person approves"
    )(
      Object.fromEntries(
        previewsOf(steps).map((as) => [as, ran.results[as] ?? null])
      )
    );
    const page = fieldsOf(shows);
    const unshown = termsOf(steps).find(
      (field) =>
        page[field] === undefined || page[field] === null || page[field] === ""
    );
    if (unshown !== undefined) {
      return yield* new UnexpectedPage({
        what: `the ${unshown} the action goes to or pays`,
      });
    }
    const refusal = ACTIONS[plan.action].refuses?.(page, plan);
    if (refusal !== undefined) {
      return yield* new UnexpectedPage({ what: refusal });
    }
    const total = plan.action === "buy" ? (centsOf(page.total ?? "") ?? 0) : 0;
    const facts = askedOf(plan);
    const { expires, quote } = yield* store.offer({
      account,
      kept: { run: encodeKept({ account: ran.account, plan }) },
      shown: { asked: facts, shows },
      spec: SPEND[plan.action],
      total,
    });
    return { action: plan.action, asked: facts, expires, quote, shows, total };
  })
);

/**
 * The run failed after the step that acts, so it may have happened: read the page back, and say
 * done only when it shows the action took effect. Never run it again as if nothing happened.
 */
const readBack = (
  plan: Plan,
  account: string,
  page: Readonly<Record<string, string | null>>,
  failure: MaybeDone
) =>
  Effect.gen(function* readingBack() {
    const unknown = (now: string) =>
      new OutcomeUnknown({
        action: plan.action,
        reason: `${failure.cause} at step ${failure.step}, after the step that acts; ${now}`,
      });
    if (failure.needs !== undefined) {
      return yield* unknown(
        "the account needs the person before the page can be read again"
      );
    }
    const steps = readBackSteps(plan);
    if (steps === undefined) {
      return yield* unknown("look at the event's check-in page");
    }
    const after = yield* runOn({ account, intent: "read", steps }).pipe(
      Effect.flatMap(({ results }) => pageSays(results)),
      Effect.catch(() =>
        Effect.fail(unknown("reading the page back failed too"))
      )
    );
    if (!ACTIONS[plan.action].took(page, after)) {
      return yield* unknown(`the page now says ${after.text ?? "nothing"}`);
    }
    return after;
  });

/**
 * Once the quote is spent (the person allowed this very call; see store.spend), build the write
 * from the facts the person approved and run the steps again: web-sessions acts only while the
 * page shows exactly those facts right before the step that acts.
 */
const act = (
  input: { readonly shows: Shown },
  kept: Readonly<Record<string, string>>,
  approval: PersonApproved<ApprovalSpec>
) =>
  Effect.gen(function* acting() {
    const { account, plan } = yield* decodeKept(kept.run ?? "").pipe(
      Effect.orDie
    );
    (yield* EvlogLogger).set({ luma: { action: plan.action } });
    const steps = actionSteps(plan);
    const page = fieldsOf(input.shows);
    // What each preview must show again: what the person approved, this call's own arguments.
    const intent = yield* luma.approvedWrite(approval, {
      account,
      shows: input.shows,
      steps,
      write: ACTIONS[plan.action].sentence(page),
    });
    const after = yield* actOn({ account, intent, steps }).pipe(
      Effect.flatMap(({ results }) => pageSays(results)),
      // Sent, and no answer: it may have happened. "Unavailable" says it did not, so only a call
      // that web-sessions surely never ran is that.
      Effect.catchTag("CallFailed", (failed) =>
        Effect.fail(
          neverLanded(failed, run)
            ? new SiteUnavailable({
                reason: `nothing was done: ${failed.message}`,
                site: luma.site.id,
              })
            : new OutcomeUnknown({
                action: plan.action,
                reason: failed.message,
              })
        )
      ),
      Effect.catchTag("MaybeDone", (failure) =>
        readBack(plan, account, page, failure)
      )
    );
    const done = ACTIONS[plan.action].took(page, after);
    // Nothing else reads a check-in back: what the page does not say, nobody can tell.
    if (!done && plan.action === "check-in") {
      return yield* new OutcomeUnknown({
        action: plan.action,
        reason:
          "the page does not say that the guest is checked in; look at the event's check-in page",
      });
    }
    return { done, page_says: after.text };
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

export const accountSettingsLive = implement(
  accountSettings,
  refusing(
    accountSettings,
    ({ what }) =>
      new NotPossible({
        capability: `Changing the account's ${what === "delete" ? "existence" : what}`,
        reason:
          "it changes or hands over the Luma account itself, which only the person does, in Luma's settings (luma.com/settings).",
      }),
    ({ what }) => Effect.succeed({ not_possible: what })
  )
);
