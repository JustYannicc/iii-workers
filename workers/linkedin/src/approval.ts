// A change in two calls with the same input. The preview (`<change>::preview`) opens LinkedIn's
// form, fills it in (steps marked prepares: only the open form changes, which only the person
// sees), reads it right before Save and stops there: it returns the change in words and what the
// form shows, and saves nothing. The save starts only on the person's approval of exactly that
// call in approval-gate, spent once (its handler asks before anything else, changes.ts); it
// builds its write with web-sessions' approvedWrite from that proof and from its own arguments,
// then runs the same steps, and web-sessions presses Save only if the form shows exactly what
// those arguments say, else NotAsAgreed and nothing is saved.
//
// What the form must show is rebuilt from the call's own input, never read from a caller: the
// headline as typed, the share switch as asked, the entry's name as the person gave it.
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { CallFailed, EvlogLogger, neverLanded } from "iii-effect";
import type { ApprovalSpec, PersonApproved } from "person-approval";
import { run } from "web-sessions/contracts";
import { MaybeDone, NotAsAgreed, UnexpectedPage } from "web-sessions/site";
import type { Step } from "web-sessions/site";

import type { Change } from "./edits.ts";
import { asAccount } from "./profile.ts";
import { linkedin } from "./site.ts";

/** The steps without their timeouts, which are a setting and may change between the calls. */
const untimed = (steps: readonly Step[]) =>
  steps.map((step) => {
    if (step.do !== "wait") {
      return step;
    }
    const { timeout_ms: _, ...rest } = step;
    return rest;
  });

/** The preview's name: the change's own fingerprint, so an approval holds for that change only. */
export const previewName = (change: Change): string =>
  `change_${createHash("sha256")
    .update(
      JSON.stringify([
        change.change,
        untimed(change.open),
        untimed(change.prepare),
        change.terms,
        change.heard,
        untimed([change.commit, ...change.after]),
      ])
    )
    .digest("hex")
    .slice(0, 40)}`;

/** What a preview names as published, and who sees it. */
type Published = NonNullable<
  Extract<Step, { readonly do: "preview" }>["published"]
>;

/** Marks a step that acts before Save as one that only builds the open form. */
const preparing = (step: Step): Step =>
  step.do === "click" ||
  step.do === "fill" ||
  step.do === "choose" ||
  step.do === "press"
    ? { ...step, prepares: true }
    : step;

/**
 * The run's steps: the form opened and filled in, the preview right before Save naming what is
 * published (and, where the form shows it, who sees it), then Save, the one step that commits.
 */
export const stepsOf = (change: Change, as: string): Step[] => {
  const fields = Object.keys(change.terms.reads);
  const audience = "field" in change.heard ? change.heard.field : undefined;
  const content = fields.filter((name) => name !== audience);
  const published: Types.Mutable<Published> = {
    content: content.length === 0 ? fields : content,
  };
  if (audience !== undefined) {
    published.audience = audience;
  }
  return [
    ...change.open,
    ...change.prepare.map(preparing),
    { as, do: "preview", fields: change.terms.reads, published },
    { ...change.commit, commits: true },
    ...change.after,
  ];
};

const Shown = Schema.Record(Schema.String, Schema.NullOr(Schema.String));

/** A record as one line, for the person and the agent: field and what it reads. */
const asWords = (record: Readonly<Record<string, string | null>>) =>
  Object.entries(record)
    .map(([field, said]) => `${field}: ${JSON.stringify(said)}`)
    .join(", ");

/** Whether the form showed exactly what the change needs it to. */
const showsAll = (
  shown: Readonly<Record<string, string | null>>,
  want: Readonly<Record<string, string>>
) =>
  Object.keys(shown).length === Object.keys(want).length &&
  Object.entries(want).every(([field, said]) => shown[field] === said);

/** A change's input as the preview and the save take it. */
export interface Asked {
  readonly account?: string;
}

/** Where a change runs: the account named, and the one web-sessions runs as, which a save binds. */
export interface Target {
  readonly asked: Asked;
  readonly account: string;
}

/**
 * Runs one change's preview: the form filled in, read right before Save, and nothing saved. A
 * form that shows something else (LinkedIn's suggestion for a typeahead read otherwise, an entry
 * named otherwise) is NotAsAgreed now, so the person is never asked for a save that cannot go on.
 */
const previewOf = (
  change: Change,
  as: string,
  steps: readonly Step[],
  at: Target
) =>
  Effect.gen(function* previewing() {
    const done = yield* linkedin.run({
      ...asAccount(at.asked.account),
      intent: { write: change.change },
      steps,
    });
    if (done.stopped !== "preview") {
      return yield* new UnexpectedPage({
        site: linkedin.site.id,
        what: "a preview that did not stop before Save",
      });
    }
    const shown = yield* linkedin.as(
      Shown,
      "the change's preview"
    )(done.results[as]);
    if (!showsAll(shown, change.terms.shows)) {
      return yield* new NotAsAgreed({
        expected: asWords(change.terms.shows),
        found: asWords(shown),
        site: linkedin.site.id,
        step: steps.findIndex((s) => s.do === "preview") + 1,
      });
    }
    return {
      account: done.account,
      change: change.change,
      shown,
      status: "preview" as const,
    };
  });

/** Time for a save's whole worst case: the account's turn, the form filled in, and LinkedIn taking it. */
const SAVE_TIMEOUT = "3 minutes";

/** A save that got no answer, unless web-sessions surely never ran it. */
const isUnanswered = (failure: { readonly _tag: string }) =>
  failure instanceof CallFailed && !neverLanded(failure, run);

/** What such a save is told as: it may have been saved, at the step that saves. */
const unanswered = (steps: readonly Step[]) => {
  const save = steps.findIndex((step) => "commits" in step && step.commits) + 1;
  return new MaybeDone({
    cause: "SiteUnavailable",
    committed: save,
    site: linkedin.site.id,
    step: save,
  });
};

/**
 * Runs one change: its preview without `proof`; with the proof of the person's approval of exactly
 * this call, the save, built with approvedWrite from it and from the change's own arguments. When
 * Save acted and the run failed after it (MaybeDone), `settle` reads the profile back: saved when
 * it shows the change, else the MaybeDone stands. It is never run again as if nothing happened.
 */
export const send = <E, R, R2 = never>(
  fn: string,
  at: Target,
  made: Effect.Effect<Change, E, R>,
  proof?: PersonApproved<ApprovalSpec>,
  settle?: (maybe: MaybeDone) => Effect.Effect<unknown, MaybeDone, R2>
) =>
  Effect.gen(function* sending() {
    const log = yield* EvlogLogger;
    const change = yield* made;
    const as = previewName(change);
    const steps = stepsOf(change, as);
    // The change is the person's own text: only which function made it goes on the event.
    log.set({
      linkedin: {
        change: fn,
        saving: proof !== undefined,
        steps: steps.length,
      },
    });
    if (proof === undefined) {
      const previewed = yield* previewOf(change, as, steps, at);
      log.set({ linkedin: { status: "preview" } });
      return previewed;
    }
    const intent = yield* linkedin.approvedWrite(proof, {
      account: at.account,
      audience: "stated" in change.heard ? change.heard.stated : undefined,
      shows: { [as]: change.terms.shows },
      steps,
      write: change.change,
    });
    const account = yield* linkedin
      .run(
        {
          ...asAccount(at.asked.account),
          intent,
          steps,
        },
        { timeout: SAVE_TIMEOUT }
      )
      .pipe(
        Effect.map((done) => done.account),
        // Sent, and no answer: Save may have been pressed. Never told as a call that did nothing.
        Effect.catchIf(isUnanswered, () => Effect.fail(unanswered(steps))),
        Effect.catchTag("MaybeDone", (maybe) => {
          log.set({
            linkedin: { maybe_done: { cause: maybe.cause, step: maybe.step } },
          });
          return settle === undefined
            ? Effect.fail(maybe)
            : settle(maybe).pipe(Effect.as(at.account));
        })
      );
    log.set({ linkedin: { status: "saved" } });
    return { account, change: change.change, status: "saved" as const };
  });
