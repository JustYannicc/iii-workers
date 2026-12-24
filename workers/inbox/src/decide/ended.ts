// What became of a held call that is gone. The gate says a state and two times, and for a call from outside
// iii's chats also the function, the name it was asked under and the account, so that the person knows what to
// have asked again. Never a value. After a restart the gate has these from stored state, which proves nothing.
import { Clock, Effect, Option, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import { ago } from "./always-page.ts";
import { escape, page, paragraph } from "./document.ts";
import type { Page } from "./document.ts";
import { isOutside } from "./gate.ts";
import { linked, recent } from "./links.ts";
import * as pages from "./page.ts";
import { DECIDE_PATH } from "./place.ts";
import type { Place } from "./place.ts";
import { cut, nameGiven, said, visible } from "./shown.ts";

export const waitingOutcome = defineFunction({
  description:
    "Says what became of one held call, and of one from outside also what it was, without its values.",
  id: "approval::waiting-outcome",
  input: Schema.Struct({
    function_call_id: Schema.String,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    asked_by: Schema.optionalKey(Schema.String),
    ended_at: Schema.optionalKey(Schema.Int),
    function_id: Schema.optionalKey(Schema.String),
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

type Outcome = typeof waitingOutcome.output.Type;

const line = (name: string, text: string | undefined) =>
  text === undefined ? "" : `<dt>${name}</dt><dd>${escape(text)}</dd>`;

/** What the call was, as far as the gate says it. */
const whatItWas = ({ account, asked_by: name, function_id: id }: Outcome) => {
  const lines = [
    line(
      "Function",
      // Not `said`: a name such as "onepassword::logins::find" looks like a credential to it.
      id === undefined ? undefined : cut(visible(id).replaceAll("\n", " "))
    ),
    line(
      "Name it gave, not checked",
      name === undefined ? undefined : `“${nameGiven(name)}”`
    ),
    line("Account", account === undefined ? undefined : cut(said(account))),
  ].join("");
  return lines === "" ? "" : `<dl>${lines}</dl>`;
};

const toldOf = (outcome: Outcome, outside: boolean, now: number): Page => {
  const { ended_at: ended, state } = outcome;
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
    `${paragraph(state === "refused" && !outside ? DENIED_IN_CHAT : text)}${ended === undefined ? "" : paragraph(`That was ${ago(ended, now)}.`)}${outside ? whatItWas(outcome) : ""}${toList}`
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

const AT_ONCE = 8;
/** The most calls asked about for one look at the list: more than the gate lets wait, which one restart can end. */
const MOST_ASKED = 300;
/** For all of them together, since what waits is shown only after it. */
const ASKED_FOR = "3 seconds";

const lostEntry = (outcome: Outcome, now: number) =>
  `<li>${whatItWas(outcome) || paragraph("The approval gate does not say what it was.")}${outcome.ended_at === undefined ? "" : paragraph(`That was ${ago(outcome.ended_at, now)}.`)}</li>`;

/**
 * The calls from outside that a restart of the gate ended. The gate has no list of them and whoever asked is not
 * told, so each one whose link went out and that is not listed any more is asked about.
 */
export const lostSection = (folder: string, listed: readonly string[]) =>
  Effect.gen(function* tellLost() {
    const now = yield* Clock.currentTimeMillis;
    const gone = (yield* recent(folder, now)).filter(
      (each) => isOutside(each) && !listed.includes(each.id)
    );
    const lost: Outcome[] = [];
    let unanswered = gone.length;
    yield* Effect.forEach(
      gone.slice(0, MOST_ASKED),
      ({ function_call_id, session_id }) =>
        call(
          waitingOutcome,
          { function_call_id, session_id },
          // So that none stays open once the page has stopped waiting.
          { timeout: ASKED_FOR }
        ).pipe(
          Effect.tap((outcome) =>
            Effect.sync(() => {
              unanswered -= 1;
              if (outcome.state === "lost") {
                lost.push(outcome);
              }
            })
          ),
          Effect.catch(({ code, message }) =>
            Effect.sync(() => {
              // A gate that has forgotten it, or can't say it at all, leaves nothing to tell.
              if (
                code === "function_not_found" ||
                /approval\/not_found/u.test(`${code} ${message}`)
              ) {
                unanswered -= 1;
              }
            })
          )
        ),
      { concurrency: AT_ONCE, discard: true }
    ).pipe(Effect.timeoutOption(ASKED_FOR));
    const isPartial = unanswered > 0;
    if (lost.length === 0 && !isPartial) {
      return "";
    }
    const told =
      lost.length === 0
        ? ""
        : `<h2>Ended by a restart</h2>${paragraph("The approval gate restarted while these waited. Nothing ran, and the agent has to ask again.")}<ul>${lost
            .toSorted((one, other) => other.held_at - one.held_at)
            .map((each) => lostEntry(each, now))
            .join("")}</ul>`;
    return `${told}${isPartial ? paragraph("Not every earlier call could be checked, so a restart may have ended one that is not listed here.") : ""}`;
  });
