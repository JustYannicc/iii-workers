// A run's message to the person. Any agent's call reaches notify::send as the harness's, so notify
// lets none of them ring the person's phone; this worker knows which chats are its runs, and sends for
// those alone. Nothing of the caller's is believed: the message is the run's current step, worked out
// again from its definition and what its steps answered.
import { createHash } from "node:crypto";

import { Clock, Effect, Option, Predicate, Schedule, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { notify } from "notify/contracts";
import type { Failure } from "notify/contracts";

import { tellProblems } from "./check.ts";
import { NotTold, tell } from "./contracts.ts";
import { everyStep } from "./definition.ts";
import type { Step } from "./definition.ts";
import { readable, seen } from "./names.ts";
import { nextOf, NOTIFY } from "./next.ts";
import type { NextCall } from "./next.ts";
import { chatOf, messagesOf, runOfChat, wasStopped } from "./runs.ts";
import { callersChat } from "./session.ts";
import { MOST_TOLD, Store } from "./store.ts";
import type { Run } from "./store.ts";
import { readRun } from "./transcript.ts";
import { isToSayAgain } from "./triggers.ts";

const nobody = () =>
  new NotTold({
    reason: "Only a step of a running automation can send this.",
  });

/** The run whose step asks: one under way here, in the chat the harness says the call is from. */
const askingRun = Effect.gen(function* findRun() {
  const chat = yield* callersChat;
  const key = chat === undefined ? undefined : runOfChat(chat);
  const run =
    key === undefined ? Option.none<Run>() : yield* (yield* Store).run(key);
  // One switched off meanwhile says nothing more.
  return Option.isSome(run) && !(yield* wasStopped(run.value))
    ? run.value
    : yield* nobody();
});

interface Asked {
  /** How many messages the run asked for before this one. */
  readonly before: number;
  readonly next: NextCall;
}

/** The step it is at, when that is a message and the call for it is the one under way. */
const messageOf = (run: Run) =>
  Effect.gen(function* findMessage() {
    const { open, results } = readRun(yield* messagesOf(chatOf(run)));
    // An earlier call whose answer was lost stays failed, as it was when the run went on past it.
    const done = new Map([...results].filter(([callId]) => !open.has(callId)));
    const next = nextOf(run.steps, run.event, done);
    if (
      next.kind !== "call" ||
      next.function !== NOTIFY ||
      !open.has(next.callId)
    ) {
      return yield* nobody();
    }
    const messages = new Set(
      everyStep(run.steps).flatMap((step) =>
        step.kind === "call" && step.function === NOTIFY ? [step.id] : []
      )
    );
    const before = [...done.keys()].filter((callId) =>
      messages.has(callId.split(".")[0] ?? "")
    ).length;
    return { before, next } satisfies Asked;
  });

const Message = Schema.Struct({
  body: Schema.String,
  title: Schema.String,
  urgency: Schema.optionalKey(Schema.Literals(["low", "normal", "urgent"])),
});
const readMessage = Schema.decodeUnknownOption(Message);

/** notify takes a title of 240 bytes and a body of 4000; the name leaves the title its room. */
const TITLE = 220;
const NAME = 90;
const BODY = 3900;

/** `text` cut to `most` bytes, never through a character. */
const within = (text: string, most: number): string => {
  if (Buffer.byteLength(text) <= most) {
    return text;
  }
  let kept = "";
  let size = Buffer.byteLength("…");
  for (const character of text) {
    size += Buffer.byteLength(character);
    if (size > most) {
      break;
    }
    kept += character;
  }
  return `${kept}…`;
};

/**
 * Whose word it is stands first, in words nobody chooses: a mail's words, or an automation called
 * after a part of iii, pass for nobody else's.
 */
const headed = (run: Run, title: string): string => {
  const name = seen(run.name).replaceAll('"', "'");
  const from = `Automation "${within(name === "" ? "without a name" : name, NAME)}"`;
  const said = seen(title);
  return said === "" ? from : within(`${from}: ${said}`, TITLE);
};

/** The step as the automation has it written. */
const writtenOf = (run: Run, { step }: NextCall) =>
  everyStep(run.steps).find(
    (written) => written.id === step && written.kind === "call"
  );

/** Its link as it is written: one that a run filled in is another's choice. */
const linkOf = (written: Step | undefined): string | undefined => {
  const link = written?.kind === "call" ? written.with?.link : undefined;
  return Predicate.isString(link) && !link.includes("{{") ? link : undefined;
};

/** Save refuses what a message would lose; an automation from before that still has it. */
const LEFT_OUT =
  "Only its title, body, urgency and a link written out went along: save the automation again to see what did not.";

/** The same for the same message however often it is tried, so nobody is told twice. */
const deliveryOf = (run: Run, what: string): string =>
  `automation-${createHash("sha256")
    .update(JSON.stringify([run.automation, run.id, what]))
    .digest("hex")
    .slice(0, 40)}`;

type Told = typeof tell.output.Type;

/** notify has it, or may have it: what it says then ends no run and is sent no second time. */
const settled = <A, R>(
  sent: Effect.Effect<A, NotTold | typeof Failure.Type, R>
) =>
  sent.pipe(
    Effect.as<Told>({ told: true }),
    Effect.catchTags({
      DeliveryExpired: () =>
        Effect.succeed<Told>({
          note: "It could not be delivered within a day.",
          told: false,
        }),
      DeliveryPending: () =>
        Effect.succeed<Told>({ note: "It is on its way.", told: true }),
      DeliveryUnknown: () =>
        Effect.succeed<Told>({
          note: "It may not have arrived, and is not sent again.",
          told: true,
        }),
    }),
    Effect.mapError((failed) =>
      failed._tag === "CallFailed" || failed._tag === "NotTold"
        ? failed
        : new NotTold({ reason: `${failed._tag}: ${failed.message}` })
    )
  );
const PATIENCE = { timeout: "20 seconds" } as const;

/** One switched off meanwhile says nothing more: asked right before anything goes out. */
const stillOn = (run: Run) =>
  wasStopped(run).pipe(
    Effect.flatMap((isOff) => (isOff ? Effect.fail(nobody()) : Effect.void))
  );

/** How long after its first try a message may be tried once more. */
const TRIED_FOR = 10_000;

/**
 * Tried again while surely nothing was sent, as when notify starts again. Not when the chat was written
 * to too often: that takes longer than a run should stand still. It ends by the clock and not by a
 * count, since a try may itself wait long, and repeat, before it fails.
 */
export const untilThere = <A, R>(
  sent: Effect.Effect<A, NotTold | typeof Failure.Type, R>
) =>
  Effect.gen(function* trying() {
    const began = yield* Clock.currentTimeMillis;
    return yield* sent.pipe(
      Effect.retry({
        schedule: Schedule.spaced("1 second"),
        while: (failed) =>
          failed._tag !== "NotTold" &&
          failed._tag !== "TooFast" &&
          isToSayAgain(failed)
            ? Clock.currentTimeMillis.pipe(
                Effect.map((now) => now - began < TRIED_FOR)
              )
            : Effect.succeed(false),
      })
    );
  });

export const tellLive = implement(tell, () =>
  Effect.gen(function* tellOnce() {
    const log = yield* EvlogLogger;
    const run = yield* askingRun;
    log.set({ automation: { id: run.automation, run: run.id } });
    const { before, next } = yield* messageOf(run);
    const message = Option.getOrUndefined(readMessage(next.shown));
    if (message === undefined) {
      return yield* new NotTold({
        reason:
          "Its title and its body have to be texts, and its urgency low, normal or urgent.",
      });
    }
    const body = readable(message.body);
    if (body === "") {
      return yield* new NotTold({ reason: "There is nothing in its body." });
    }
    const turn = yield* (yield* Store).countTold(
      { automation: run.automation, before, id: `${run.id}/${next.callId}` },
      yield* Clock.currentTimeMillis
    );
    log.set({ automation: { told: turn } });
    if (turn === "tried") {
      return {
        note: "It may have gone out before, and is not sent again.",
        told: false,
      };
    }
    if (turn === "more") {
      const more = {
        body: "There is more in Apps than it may send.",
        deliveryId: deliveryOf(run, `more ${next.callId}`),
        title: headed(run, ""),
      };
      yield* settled(
        stillOn(run).pipe(
          Effect.andThen(call(notify, more, PATIENCE)),
          untilThere
        )
      );
    }
    if (turn !== "message") {
      return {
        note: `Not sent: an automation sends at most ${MOST_TOLD.run} messages in one run and ${MOST_TOLD.day} within a day.`,
        told: false,
      };
    }
    const written = writtenOf(run, next);
    const link = linkOf(written);
    const notice = {
      ...message,
      body: within(body, BODY),
      deliveryId: deliveryOf(run, next.callId),
      title: headed(run, message.title),
    };
    const said = yield* settled(
      stillOn(run).pipe(
        Effect.andThen(
          call(
            notify,
            link === undefined ? notice : { ...notice, link },
            PATIENCE
          )
        ),
        untilThere
      )
    );
    const isWhole =
      written?.kind !== "call" || tellProblems(written).length === 0;
    return isWhole ? said : { note: LEFT_OUT, ...said };
  })
);
