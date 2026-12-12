// A change in two calls. The preview (`<change>::preview`) opens LinkedIn's form, reads it at a
// web-sessions preview before anything is typed or clicked, and stops there: it returns the change
// in words and the preview's digest, and saves nothing. The save, the change itself with the same
// input and those digests, starts only on the person's approval of exactly that call in
// approval-gate, spent once (its handler asks before anything else, changes.ts); then it runs the
// same steps, and web-sessions goes past the preview only if the form still shows what it showed,
// else NotAsAgreed and nothing is saved.
//
// A preview reads what the page shows: text and attributes, before the input is typed. So it is
// named for the change itself (its sentence, built from the input, and its steps): the digest
// binds what the profile says once saved, and an approval for one change never matches another.
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import type { ApprovalSpec, PersonApproved } from "person-approval";
import { NotAsAgreed } from "web-sessions/site";
import type { Step } from "web-sessions/site";

import type { Change } from "./edits.ts";
import { runOnLinkedIn } from "./egress.ts";
import { asAccount } from "./profile.ts";
import { linkedin } from "./site.ts";
import { preview } from "./steps.ts";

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
        change.shows,
        untimed(change.acts),
      ])
    )
    .digest("hex")
    .slice(0, 40)}`;

/** A change's input as the preview and the approval take it. */
export interface Asked {
  readonly account?: string;
  readonly approved?: Readonly<Record<string, string>>;
  /** The person's approval the save's handler asked for; web-sessions refuses a save without it. */
  readonly proof?: PersonApproved<ApprovalSpec>;
}

const Shown = Schema.Record(Schema.String, Schema.NullOr(Schema.String));

/**
 * Runs one change: up to its preview without `approved`; with it (after the approval), through to the
 * save. A call whose previews do not cover this change stops at the preview again; that is
 * NotAsAgreed, since the person approved something else.
 */
export const send = <E, R>(
  fn: string,
  input: Asked,
  made: Effect.Effect<Change, E, R>
) =>
  Effect.gen(function* run() {
    const log = yield* EvlogLogger;
    const change = yield* made;
    const as = previewName(change);
    const steps = [...change.open, preview(as, change.shows), ...change.acts];
    const { approved } = input;
    // The change is the person's own text: only which function made it goes on the event.
    log.set({
      linkedin: {
        approved: approved !== undefined,
        change: fn,
        steps: steps.length,
      },
    });
    const done = yield* runOnLinkedIn({
      ...asAccount(input.account),
      // web-sessions' old path (legacy), until this worker moves to its approvedWrite.
      intent:
        approved === undefined
          ? { legacy: true, write: change.change }
          : {
              approved,
              legacy: true,
              proof: input.proof,
              write: change.change,
            },
      steps,
    });
    if (done.stopped !== "preview") {
      log.set({ linkedin: { status: "saved" } });
      return {
        account: done.account,
        change: change.change,
        status: "saved" as const,
      };
    }
    if (approved !== undefined) {
      return yield* new NotAsAgreed({
        expected: "the change the person approved",
        found: "another change; call its preview again, and ask the person",
        site: linkedin.site.id,
        step: change.open.length + 1,
      });
    }
    const shown = yield* linkedin.as(
      Shown,
      "the change's preview"
    )(done.results[as]);
    log.set({ linkedin: { status: "preview" } });
    return {
      account: done.account,
      change: change.change,
      previews: done.previews ?? {},
      shown,
      status: "preview" as const,
    };
  });
