// What the layer's tests share: made-up conversations, a stand-in source and a stand-in embedder,
// and one worker per data folder with every wide event kept.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer } from "effect";
import type { Result } from "effect";
import type { WideEvent } from "evlog";
import { CallFailed, call, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  archiveAllLive,
  archiveLive,
  continueLive,
  deleteAllLive,
  describeContinueLive,
  describeDeleteAllLive,
  describeDeleteLive,
  describeMoveLive,
  describeShareLive,
  describeUnshareLive,
  moveLive,
  removeLive,
  renameLive,
  sharedLinksLive,
  shareLive,
  unarchiveLive,
  unshareLive,
} from "../src/assistant.ts";
import {
  ImportFailed,
  ingestAdd,
  ingestBegin,
  ingestFinish,
  OlderExport,
  sourceContracts,
} from "../src/contracts.ts";
import type { Incoming } from "../src/contracts.ts";
import { backfillLive, embedLive } from "../src/embedder.ts";
import { forgetAllLive, forgetLive } from "../src/forget.ts";
import { importLive, listLive, readLive, statusLive } from "../src/handlers.ts";
import { indexAt } from "../src/host.ts";
import {
  importsLive,
  ingestAddLive,
  ingestBeginLive,
  ingestFinishLive,
  onConversationsChangedLive,
} from "../src/ingest.ts";
import { routerEmbed } from "../src/router.ts";
import { searchLive } from "../src/search.ts";
import { settings } from "../src/settings.ts";

const at = (iso: string) => Date.parse(iso);

/** Three made-up conversations, as a source hands them over. Every text is invented. */
export const chats = (): Incoming[] => [
  {
    archived: false,
    createdAt: at("2026-03-02T08:00:00Z"),
    id: "conv-sourdough",
    messages: [
      {
        createdAt: at("2026-03-02T08:00:01Z"),
        id: "q1",
        role: "user",
        text: "My sourdough starter smells like nail polish remover. Is it dead?",
      },
      {
        createdAt: at("2026-03-02T08:00:03Z"),
        id: "a1",
        role: "assistant",
        text: "Not dead: the acetone smell means it is hungry. Feed it twice a day at room temperature.",
      },
      {
        createdAt: at("2026-03-02T08:01:00Z"),
        id: "q2",
        role: "user",
        text: "How much flour per feeding?",
      },
      {
        createdAt: at("2026-03-02T08:01:01Z"),
        id: "a2",
        role: "assistant",
        text: "Equal weights of starter, flour and water, such as 50 g each.",
      },
    ],
    title: "Sourdough starter rescue",
    updatedAt: at("2026-03-02T08:01:01Z"),
    url: "https://chatgpt.com/c/conv-sourdough",
  },
  {
    archived: true,
    createdAt: at("2026-05-10T18:00:00Z"),
    id: "conv-taxes",
    messages: [
      {
        createdAt: at("2026-05-10T18:00:00Z"),
        id: "q1",
        role: "user",
        text: "Can I deduct my home office invoice from freelance income?",
      },
      {
        createdAt: at("2026-05-10T18:00:04Z"),
        id: "a2",
        role: "assistant",
        text: "Usually yes, if the room is used only for work. Keep the invoice with your records.",
      },
    ],
    title: "Freelance deductions",
    updatedAt: at("2026-05-10T18:00:04Z"),
    url: null,
  },
  {
    archived: false,
    createdAt: at("2026-09-20T07:30:00Z"),
    id: "conv-puppy",
    messages: [
      {
        createdAt: at("2026-09-20T07:30:00Z"),
        id: "q1",
        role: "user",
        text: "[image]\nOur dog keeps chewing the sofa while we are at work.",
      },
      {
        createdAt: at("2026-09-20T07:30:05Z"),
        id: "a1",
        role: "assistant",
        text: "Crate training and a frozen chew toy usually stop it within two weeks.",
      },
    ],
    title: "Untitled",
    updatedAt: at("2026-09-20T07:30:05Z"),
    url: null,
  },
];

/** Words in the made-up conversations that no wide event may carry. */
export const PRIVATE = [
  "Sourdough",
  "nail polish",
  "acetone",
  "Freelance",
  "sofa",
];

// --- A stand-in source, `standin`: hands over `offered` in batches of two. ------------------

export const SOURCE = "standin";
const standin = sourceContracts(SOURCE);
let offered: Incoming[] = chats();
let offeredFile = "export-1.zip";
let offeredAt = 0;
let refuse: string | null = null;
let canList = true;
let whileDeleting: Effect.Effect<unknown, never, IIIWorker> = Effect.void;

/** Whether the stand-in source can list the exports it stores. */
export const listing = (can: boolean) => {
  canList = can;
};

/** What happens while the stand-in source deletes its exports, once. */
export const duringDelete = (
  step: Effect.Effect<unknown, never, IIIWorker>
) => {
  whileDeleting = step;
};

/**
 * What the stand-in source hands over on its next import: an export uploaded at `uploadedAt`,
 * later than the one before it unless given.
 */
export const offer = (
  next: Incoming[],
  file = "export-1.zip",
  uploadedAt = offeredAt + 1000
) => {
  offered = next;
  offeredFile = file;
  offeredAt = uploadedAt;
  refuse = null;
};

/** Many made-up conversations holding one word, most of them ranked alike. Every text is invented. */
export const lanterns = (count: number): Incoming[] =>
  Array.from({ length: count }, (_, n) => ({
    archived: false,
    createdAt: Date.parse("2026-01-01T00:00:00Z") + n * 60_000,
    id: `conv-lantern-${n}`,
    messages: [
      {
        createdAt: Date.parse("2026-01-01T00:00:00Z") + n * 60_000,
        id: "q1",
        role: "user" as const,
        text: `Is lantern oil ${"still ".repeat(n % 4)}safe indoors?`,
      },
    ],
    title: `Note ${n}`,
    updatedAt: Date.parse("2026-01-01T00:00:00Z") + n * 60_000,
    url: null,
  }));

/** The stand-in source's next import fails with this reason. */
export const refuseNext = (reason: string) => {
  refuse = reason;
};

const standinLive = [
  implement(standin.describe, () =>
    Effect.succeed({
      name: "Stand-in",
      route: "export" as const,
      exports: canList
        ? [
            {
              name: offeredFile,
              size: 1000,
              uploadedAt: new Date(offeredAt).toISOString(),
            },
          ]
        : null,
    })
  ),
  implement(standin.import, ({ keepMissing, notBefore }) =>
    Effect.gen(function* importStandin() {
      if (refuse !== null) {
        return yield* new ImportFailed({
          file: offeredFile,
          reason: refuse,
          source: SOURCE,
        });
      }
      if (notBefore !== undefined && offeredAt < notBefore) {
        return yield* new OlderExport({ file: offeredFile, source: SOURCE });
      }
      const { importId } = yield* call(ingestBegin, {
        file: offeredFile,
        source: SOURCE,
        startedAt: Date.now(),
        uploadedAt: offeredAt,
      }).pipe(Effect.orDie);
      for (let index = 0; index < offered.length; index += 2) {
        yield* call(ingestAdd, {
          conversations: offered.slice(index, index + 2),
          importId,
        }).pipe(Effect.orDie);
      }
      return yield* call(ingestFinish, {
        importId,
        keepMissing: keepMissing ?? false,
        skipped: 0,
      }).pipe(Effect.orDie);
    })
  ),
  implement(standin.forgetExports, () =>
    Effect.gen(function* deleting() {
      const step = whileDeleting;
      whileDeleting = Effect.void;
      yield* step;
      return { deleted: 2 };
    })
  ),
];

// --- A stand-in for llm-router's router::embed: words of one topic share a dimension. ----------

const TOPICS = [
  ["dog", "puppy", "chewing", "crate", "sofa", "canine", "chew"],
  ["sourdough", "starter", "flour", "bread", "baking", "loaf", "yeast"],
  ["deduct", "invoice", "income", "tax", "taxes", "office", "receipts"],
];
const vectorOf = (input: string) => {
  const words = input.toLowerCase().match(/[a-z]+/gu) ?? [];
  return [
    ...TOPICS.map(
      (topic) => words.filter((word) => topic.includes(word)).length
    ),
    0.01,
  ];
};
export const embedCalls: number[] = [];
/** When set, the stand-in answers in this model whatever it was asked: a router that moved on. */
export const router = { answerAs: null as string | null };
const routerStandIn = implement(routerEmbed, ({ input, model }) =>
  Effect.sync(() => {
    embedCalls.push(input.length);
    return {
      embeddings: input.map(vectorOf),
      model: router.answerAs ?? model ?? "topics-1",
      provider: "standin",
    };
  })
);

// --- The worker ---------------------------------------------------------------------------------

const defaults = {
  embedBatch: 2,
  embeddingModel: "",
  embeddingProvider: "",
  meaning: false,
  passageCharacters: 300,
  readLimit: 40,
  searchLimit: 10,
  snippetWords: 8,
};

/** A fresh data folder for one test. */
export const dataDir = () => mkdtempSync(path.join(tmpdir(), "chat-history-"));

/** The data folder, the settings a run differs in, and whether the source runs. */
export interface RunOptions {
  readonly folder?: string;
  readonly meaning?: boolean;
  readonly embeddingModel?: string;
  readonly withoutSource?: boolean;
  /** The code every raise of on-conversations-changed fails with, as the engine answers it. */
  readonly raiseFails?: string;
  /** The setting of that name, 10 unless given. */
  readonly removeAtMostPercent?: number;
}

/** The payloads of chat-history::on-conversations-changed, as raised. */
export const raised: unknown[] = [];

/** One worker on one data folder, run for one effect; every wide event is kept. */
export const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: RunOptions = {}
) => {
  const events: WideEvent[] = [];
  /** How each raise of on-conversations-changed in this run asked to run. */
  const dispatched: (string | undefined)[] = [];
  const folder = options.folder ?? dataDir();
  const worker = serve(
    searchLive,
    readLive,
    listLive,
    statusLive,
    importLive,
    continueLive,
    renameLive,
    moveLive,
    archiveLive,
    unarchiveLive,
    removeLive,
    shareLive,
    unshareLive,
    sharedLinksLive,
    archiveAllLive,
    deleteAllLive,
    describeContinueLive,
    describeMoveLive,
    describeDeleteLive,
    describeShareLive,
    describeUnshareLive,
    describeDeleteAllLive,
    forgetLive,
    forgetAllLive,
    ingestBeginLive,
    ingestAddLive,
    ingestFinishLive,
    onConversationsChangedLive,
    embedLive,
    routerStandIn,
    ...(options.withoutSource === true ? [] : standinLive)
  ).pipe(
    Layer.provide(importsLive),
    Layer.provide(backfillLive),
    Layer.provide(indexAt(folder)),
    Layer.provide(
      settings.of({
        ...defaults,
        embeddingModel: options.embeddingModel ?? "",
        meaning: options.meaning ?? false,
        removeAtMostPercent: options.removeAtMostPercent ?? 10,
      })
    ),
    Layer.provideMerge(
      testLayer({
        // Every event the worker raises, with its payload (wide events never carry it).
        intercept: ({ dispatch, functionId, payload }, proceed) => {
          if (functionId !== "chat-history::on-conversations-changed") {
            return proceed;
          }
          raised.push(payload);
          dispatched.push(dispatch);
          assert.equal(dispatch, "remote");
          return options.raiseFails === undefined
            ? proceed
            : Effect.fail(
                new CallFailed({
                  code: options.raiseFails,
                  functionId,
                  message: "the engine did not take the event",
                })
              );
        },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { dispatched, events, folder, result };
};

/** The success of a run, failing the test with the failure otherwise. */
export const ok = <A>(result: Result.Result<A, unknown>): A => {
  if (result._tag === "Failure") {
    assert.fail(JSON.stringify(result.failure));
  }
  return result.success;
};

/** Runs `effect` and returns its success. */
export const value = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: RunOptions = {}
) => {
  const { result } = await run(effect, options);
  return ok(result);
};

/** Runs `effect` and returns its failure. */
export const failure = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: RunOptions = {}
): Promise<E> => {
  const { result } = await run(effect, options);
  if (result._tag === "Success") {
    assert.fail("expected a failure");
  }
  return result.failure;
};
