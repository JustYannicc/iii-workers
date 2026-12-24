// What became of a held call that is gone. The gate says only a state and two times: no function, no
// value, nobody's name.
import { Clock, Effect, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { ago } from "./always-page.ts";
import { page, paragraph } from "./document.ts";
import type { Page } from "./document.ts";
import { isOutside } from "./gate.ts";
import { linked } from "./links.ts";
import * as pages from "./page.ts";
import { DECIDE_PATH } from "./place.ts";
import type { Place } from "./place.ts";

export const waitingOutcome = defineFunction({
  description: "Says what became of one held call, and nothing about it.",
  id: "approval::waiting-outcome",
  input: Schema.Struct({
    function_call_id: Schema.String,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    ended_at: Schema.optionalKey(Schema.Int),
    held_at: Schema.Int,
    /** An open list: one this page does not know is told as not known. */
    state: Schema.String,
  }),
});

const NOTHING_RAN = "Nothing ran.";
const ASK_AGAIN = "If it is still wanted, the agent has to ask again.";

/** Title and text of each state, for a call from a chat and for one from outside. */
const TOLD = {
  done: [
    "It was allowed, and it ran",
    "Whoever asked can pick up what the approval gate kept of the result, for up to a day after it ended, unless the gate restarts. Nothing tells them that it is there. It is not repeated.",
  ],
  ended: [
    "It ended before anyone decided",
    `The agent's turn or its chat ended first. Nobody allowed it. ${ASK_AGAIN}`,
  ],
  expired: [
    "Nobody answered in time",
    `It waited as long as it may. ${NOTHING_RAN} ${ASK_AGAIN}`,
  ],
  lost: [
    "A restart ended it",
    `The approval gate restarted while it waited. ${NOTHING_RAN} ${ASK_AGAIN}`,
  ],
  may_have_run: [
    "Not known whether it ran",
    "It was allowed and had started. The approval gate can't say how it ended. It is not repeated. Check the result where it would show.",
  ],
  refused: [
    "It was not allowed",
    `It was denied, or the approval gate refused it after a yes. ${NOTHING_RAN}`,
  ],
  released: [
    "It was allowed",
    "The agent got it back. How it went is in the agent's conversation.",
  ],
  running: [
    "It was allowed",
    "It runs now, unless a last check stops it. Open this again in a moment to see how it ended.",
  ],
  withdrawn: [
    "It was taken back",
    `Whoever asked no longer wants it. ${NOTHING_RAN}`,
  ],
} satisfies Readonly<Record<string, readonly [title: string, text: string]>>;
const isKnown = (state: string): state is keyof typeof TOLD =>
  Object.hasOwn(TOLD, state);
/** A call from a chat may have run up to the point where it asked for a folder. */
const DENIED_IN_CHAT =
  "It was denied. If it was allowed before, or asked for a folder, part of it may already have run: the agent's conversation shows it.";

const toList = `<p><a href="${DECIDE_PATH}">See what is waiting</a></p>`;

const notKnown = page(
  404,
  "Not known what became of it",
  `${paragraph("It is no longer waiting, and the approval gate can't say more. If it was allowed, it may have run.")}${toList}`
);

const toldOf = (
  { ended_at: ended, state }: typeof waitingOutcome.output.Type,
  outside: boolean,
  now: number
): Page => {
  if (state === "waiting") {
    // Asked between two looks at the list, or it asks something new under another link.
    return page(
      200,
      "It is waiting",
      `<p><a href="${DECIDE_PATH}">Open it from the list</a></p>`
    );
  }
  if (!isKnown(state)) {
    return notKnown;
  }
  const [title, text] = TOLD[state];
  return page(
    200,
    title,
    `${paragraph(state === "refused" && !outside ? DENIED_IN_CHAT : text)}${ended === undefined ? "" : paragraph(`That was ${ago(ended, now)}.`)}${toList}`
  );
};

/** The page for a link whose call no longer waits. Asked for only once the person has signed in. */
export const endedPage = (id: string, { folder }: Pick<Place, "folder">) =>
  Effect.gen(function* tellEnded() {
    const named = yield* linked(folder, id);
    if (Option.isNone(named)) {
      return pages.gone;
    }
    const { function_call_id, session_id } = named.value;
    const outside = isOutside({ session_id });
    const now = yield* Clock.currentTimeMillis;
    return yield* call(waitingOutcome, { function_call_id, session_id }).pipe(
      Effect.map((outcome) => toldOf(outcome, outside, now)),
      Effect.catch(({ code, message }) => {
        if (code === "function_not_found") {
          // A gate that can't say it.
          return Effect.succeed(pages.gone);
        }
        return Effect.succeed(
          /approval\/not_found/u.test(`${code} ${message}`)
            ? notKnown
            : pages.unavailable
        );
      })
    );
  });
