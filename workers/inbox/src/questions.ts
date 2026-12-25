import { createHash } from "node:crypto";

import { Clock, Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { authorize } from "./access.ts";
import { InboxError } from "./contracts.ts";
import type { Answer, Item, Question, Reply } from "./contracts.ts";
import { deliver } from "./delivery.ts";
import { find, mark, receipts, save } from "./store.ts";

const fail = (reason: InboxError["reason"]) =>
  Effect.fail(new InboxError({ reason }));

export const lookup = (id: string) =>
  Effect.gen(function* lookupQuestion() {
    const item = yield* find(id);
    if (!item) {
      return yield* fail("missing");
    }
    return item;
  });

const due = (item: Item, now: number) =>
  item.status === "open" &&
  item.expiresAt !== undefined &&
  item.expiresAt <= now;
export const visible = (item: Item, now: number): Item =>
  due(item, now) ? { ...item, status: "expired" } : item;

export const lapse = (item: Item, now: number) =>
  Effect.gen(function* expire() {
    if (!due(item, now)) {
      return item;
    }
    const expired = visible(item, now);
    return (yield* save(expired, item)) ? expired : yield* lookup(item.id);
  });

const blank = (value: string) => value.trim().length === 0;
const invalid = (input: Question) => {
  const choices = input.choices ?? [];
  return (
    blank(input.requestId) ||
    blank(input.title) ||
    choices.some(blank) ||
    new Set(choices).size !== choices.length
  );
};

const notifyChange = (item: Item) =>
  receipts.pipe(
    Effect.flatMap((seen) => deliver(item, seen)),
    Effect.catch(() =>
      Effect.gen(function* pending() {
        (yield* EvlogLogger).set({ delivery: "pending" });
      })
    )
  );

/** One id per asking worker and request, however often it is raised. */
const questionId = (worker: string, requestId: string) =>
  `q-${createHash("sha256")
    .update(JSON.stringify([worker, requestId]))
    .digest("hex")}`;

export const open = (input: Question) =>
  Effect.gen(function* openQuestion() {
    const worker = yield* authorize("owners");
    if (invalid(input)) {
      return yield* fail("invalid");
    }
    const now = yield* Clock.currentTimeMillis;
    const id = questionId(worker, input.requestId);
    const choices = input.choices ?? [];
    const deadline =
      input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt };
    const item: Item = {
      id,
      asker: worker,
      kind: "question",
      title: input.title,
      body: input.body ?? "",
      raisedAt: now,
      prompts: [
        { label: "", multiple: false, choices, freeText: choices.length === 0 },
      ],
      ...deadline,
      status: "open",
    };
    if (
      input.expiresAt !== undefined &&
      input.expiresAt <= now &&
      !(yield* find(id))
    ) {
      return yield* fail("expired");
    }
    const created = yield* save(item);
    (yield* EvlogLogger).set({ question: { created, id } });
    if (!created) {
      const prior = yield* lookup(id);
      if (
        prior.asker !== worker ||
        prior.title !== item.title ||
        prior.body !== item.body ||
        prior.expiresAt !== item.expiresAt ||
        JSON.stringify(prior.prompts[0]?.choices) !== JSON.stringify(choices)
      ) {
        return yield* fail("conflict");
      }
      return yield* lapse(prior, now);
    }
    yield* notifyChange(item);
    return item;
  });

const valid = (item: Item, reply: Reply) => {
  const choices = item.prompts[0]?.choices ?? [];
  if (choices.length === 0) {
    return (
      reply.choices.length === 0 &&
      reply.text !== undefined &&
      !blank(reply.text)
    );
  }
  return (
    reply.text === undefined &&
    reply.choices.length === 1 &&
    choices.includes(reply.choices[0] ?? "")
  );
};

export const respond = (input: Answer) =>
  Effect.gen(function* reply() {
    const prior = yield* lookup(input.id);
    const item = yield* lapse(prior, yield* Clock.currentTimeMillis);
    if (item.status !== "open") {
      if (prior.status === "open") {
        yield* notifyChange(item);
      }
      return yield* fail(item.status === "expired" ? "expired" : "closed");
    }
    if (
      input.replies.length !== 1 ||
      !input.replies[0] ||
      !valid(item, input.replies[0])
    ) {
      return yield* fail("invalid");
    }
    const answered: Item = {
      ...item,
      status: "answered",
      replies: input.replies,
    };
    if (!(yield* save(answered, item))) {
      return yield* fail("closed");
    }
    (yield* EvlogLogger).set({
      question: { id: item.id, status: answered.status },
    });
    yield* notifyChange(answered);
    return answered;
  });

export const owned = (id: string) =>
  Effect.gen(function* readOwned() {
    const worker = yield* authorize("owners");
    const item = yield* lookup(id);
    if (item.asker !== worker) {
      return yield* fail("missing");
    }
    return item;
  });

export const claimOutcome = (id: string) =>
  Effect.gen(function* claimAnswer() {
    const item = yield* owned(id);
    const current = yield* lapse(item, yield* Clock.currentTimeMillis);
    if (current.status === "open") {
      return yield* fail("invalid");
    }
    if (!(yield* mark({ key: `take/${id}`, status: "taken" }))) {
      return yield* fail("closed");
    }
    return current;
  });
