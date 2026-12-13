// The flows the tests run: a mail that is classified, asked about, reminded and sent, and a set
// of items read and reported. Knobs make each test's case happen quickly.
import { Effect, Schema } from "effect";
import type { Duration } from "effect";
import { call } from "iii-effect";

import { defineFlow, goto } from "../src/index.ts";
import type { Found } from "../src/index.ts";
import { ask, notify, report, send, WORKER } from "./harness.ts";

export const Mail = Schema.Struct({
  from: Schema.String,
  text: Schema.String,
  reply: Schema.optionalKey(Schema.String),
  /** Send, then ask again, then send again: two visits to the same stages. */
  twice: Schema.optionalKey(Schema.Boolean),
  sent: Schema.optionalKey(Schema.Int),
});
export type MailData = typeof Mail.Type;

export interface MailKnobs {
  readonly remindAfter?: Duration.Input;
  readonly remindDelivery?: "at-least-once" | "at-most-once";
  readonly leaseFor?: Duration.Input;
  readonly keepEnded?: Duration.Input;
  readonly attempts?: number;
  readonly backoff?: Duration.Input;
  /** The send stage's pause before a try again; a stage's default, 1 second, when absent. */
  readonly sendBackoff?: Duration.Input;
  /** Run before the draft stage's work: fail it, or make it slow. */
  readonly draft?: (mail: MailData) => Effect.Effect<void, string>;
  readonly poll?: (
    cursor: string | undefined
  ) => Effect.Effect<Found<MailData>>;
  readonly migrate?: {
    readonly version: number;
    readonly migrate: (old: unknown, from: number) => MailData;
  };
}

export const mailFlow = (knobs: MailKnobs = {}) =>
  defineFlow({
    askWith: (question) => call(ask, question).pipe(Effect.asVoid),
    data: Mail,
    description: "Answers bug mail",
    id: "mail",
    keepEnded: Effect.succeed(knobs.keepEnded ?? "30 days"),
    leaseFor: knobs.leaseFor ?? "300 millis",
    retryStateFor: "200 millis",
    stages: {
      ask: {
        answer: (_, { choice, text }) => {
          if (choice === "send") {
            return goto("send", text === undefined ? {} : { reply: text });
          }
          return choice === "redraft" ? goto("draft") : goto("skipped");
        },
        ask: (mail) => ({
          body: mail.reply,
          options: ["send", "redraft", "skip"],
          title: `Reply to ${mail.from}?`,
        }),
        label: "Ask me whether to send it",
        next: ["send", "draft", "skipped"],
        remind: {
          after: Effect.succeed(knobs.remindAfter ?? "1 hour"),
          run: (mail, { idempotencyKey }) =>
            call(notify, {
              key: idempotencyKey,
              text: `Still waiting: ${mail.from}`,
            }).pipe(Effect.asVoid),
          timeout: "1 second",
          calls: [notify],
          ...(knobs.remindDelivery === undefined
            ? {}
            : { delivery: knobs.remindDelivery }),
        },
      },
      draft: {
        attempts: knobs.attempts ?? 3,
        backoff: knobs.backoff ?? "50 millis",
        label: "Draft a reply",
        next: ["ask", "ignored"],
        run: (mail) =>
          Effect.gen(function* draftReply() {
            yield* knobs.draft?.(mail) ?? Effect.void;
            return mail.text.includes("spam")
              ? goto("ignored")
              : goto("ask", { reply: `Thanks, ${mail.from}` });
          }),
        timeout: "5 seconds",
      },
      ignored: "end",
      send: {
        // A stage's own default, written out.
        backoff: knobs.sendBackoff ?? "1 second",
        calls: [send],
        label: "Send the reply",
        next: ["sent", "ask"],
        run: (mail, { idempotencyKey }) =>
          Effect.gen(function* sendReply() {
            yield* call(send, { key: idempotencyKey, to: mail.from });
            const sent = (mail.sent ?? 0) + 1;
            return mail.twice === true && sent < 2
              ? goto("ask", { sent })
              : goto("sent", { sent });
          }),
      },
      sent: "end",
      skipped: "end",
    },
    start: "draft",
    worker: WORKER,
    flush: false,
    ...(knobs.poll === undefined
      ? {}
      : { catchUp: { every: "1 millis", poll: knobs.poll } }),
    ...knobs.migrate,
  });

export const Item = Schema.Struct({ name: Schema.String });

export interface SetKnobs {
  readonly read?: (item: typeof Item.Type) => Effect.Effect<void, string>;
  readonly done?: () => Effect.Effect<void, string>;
  readonly onFail?: boolean;
  readonly gate?: Effect.Effect<boolean>;
  readonly leaseFor?: Duration.Input;
}

export const setFlow = (knobs: SetKnobs = {}) =>
  defineFlow({
    data: Item,
    description: "Reads a batch",
    flush: false,
    id: "batch",
    leaseFor: knobs.leaseFor ?? "300 millis",
    retryStateFor: "200 millis",
    set: {
      done: (set, members, { idempotencyKey }) =>
        Effect.gen(function* reportSet() {
          yield* knobs.done?.() ?? Effect.void;
          yield* call(report, {
            key: idempotencyKey,
            members: members.map(
              (member) =>
                `${member.key}:${member.stage}${member.failed ? ":failed" : ""}`
            ),
          });
        }),
      label: "Report the batch",
      timeout: "2 seconds",
    },
    stages: {
      done: "end",
      dropped: "end",
      read: {
        attempts: 2,
        backoff: "20 millis",
        concurrency: 2,
        label: "Read it",
        next: ["done"],
        run: (item) =>
          (knobs.read?.(item) ?? Effect.void).pipe(Effect.as(goto("done"))),
        ...(knobs.onFail === true ? { onFail: "dropped" as const } : {}),
        ...(knobs.gate === undefined ? {} : { gate: knobs.gate }),
      },
    },
    start: "read",
    worker: WORKER,
  });
