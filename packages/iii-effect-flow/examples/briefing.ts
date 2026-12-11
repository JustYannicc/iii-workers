// A flow on a schedule: every morning, gather what the sources published, pick the best of it,
// write a briefing, read it aloud, and deliver it. One record per morning, keyed by the fire.
import { Clock, Cron, Effect, Layer, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";
import { defineFlow, goto } from "iii-effect-flow";

// Functions other workers serve. These ids stand in for whatever the engine has.
const Item = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  title: Schema.String,
  url: Schema.String,
});
export const recent = defineFunction({
  description: "What the sources published since a time.",
  id: "sources::recent",
  input: Schema.Struct({ since: Schema.String }),
  output: Schema.Struct({ items: Schema.Array(Item) }),
});
export const pick = defineFunction({
  description: "The ids of the items most worth reading.",
  id: "writer::pick",
  input: Schema.Struct({ count: Schema.Int, items: Schema.Array(Item) }),
  output: Schema.Struct({ ids: Schema.Array(Schema.String) }),
});
export const write = defineFunction({
  description: "A briefing written from the items.",
  id: "writer::write",
  input: Schema.Struct({ items: Schema.Array(Item) }),
  output: Schema.Struct({ text: Schema.String }),
});
export const speak = defineFunction({
  description: "The text read aloud; answers where the audio is.",
  id: "voice::speak",
  input: Schema.Struct({ idempotencyKey: Schema.String, text: Schema.String }),
  output: Schema.Struct({ audio: Schema.String }),
});
export const deliver = defineFunction({
  description: "Sends the briefing to the person.",
  id: "messages::send",
  input: Schema.Struct({
    audio: Schema.String,
    idempotencyKey: Schema.String,
    text: Schema.String,
  }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

/** 06:30 in Chicago, daylight saving included. */
export const morning = Cron.parseUnsafe("30 6 * * *", "America/Chicago");
const DAY = 24 * 60 * 60 * 1000;
/** A morning not started this long after its time is skipped: a briefing at noon is no use. */
const LATE = 3 * 60 * 60 * 1000;

// Each stage keeps what it made in the record, so a retry or a restart starts from there. Keep
// big things (the audio) where they are made, and a reference to them here.
const Briefing = Schema.Struct({
  audio: Schema.optionalKey(Schema.String),
  fire: Schema.String,
  items: Schema.optionalKey(Schema.Array(Item)),
  picked: Schema.optionalKey(Schema.Array(Item)),
  text: Schema.optionalKey(Schema.String),
});

/** The latest morning, if it is late by less than `LATE`: what the catch-up starts. */
export const due = (now: number) => {
  const fire = Cron.prev(morning, now);
  return now - fire.getTime() < LATE ? fire.toISOString() : undefined;
};

export const briefing = defineFlow({
  id: "briefing",
  worker: "briefing",
  description: "Writes, reads aloud and delivers the morning briefing",
  data: Briefing,
  start: "gather",
  // The net under the schedule: a morning whose fire was missed, or whose start failed, starts
  // here within a minute, unless it is too late.
  catchUp: {
    every: "1 minute",
    poll: (cursor) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((now) => {
          const fire = due(now);
          return fire === undefined || fire === cursor
            ? { cursor: cursor ?? "", items: [] }
            : { cursor: fire, items: [{ data: { fire }, key: fire }] };
        })
      ),
  },
  stages: {
    gather: {
      label: "Gather what was published",
      next: ["pick", "nothing"],
      calls: [recent],
      run: ({ fire }) =>
        call(recent, {
          since: new Date(Date.parse(fire) - DAY).toISOString(),
        }).pipe(
          Effect.map(({ items }) =>
            items.length === 0 ? goto("nothing") : goto("pick", { items })
          )
        ),
    },
    pick: {
      label: "Pick the best",
      next: ["write"],
      calls: [pick],
      run: ({ items = [] }) =>
        call(pick, { count: 5, items }).pipe(
          Effect.map(({ ids }) =>
            goto("write", {
              picked: items.filter((item) => ids.includes(item.id)),
            })
          )
        ),
    },
    write: {
      label: "Write it",
      next: ["render"],
      calls: [write],
      run: ({ picked = [] }) =>
        call(write, { items: picked }).pipe(
          Effect.map(({ text }) => goto("render", { text }))
        ),
    },
    render: {
      label: "Read it aloud",
      next: ["deliver"],
      calls: [speak],
      timeout: "5 minutes",
      run: ({ text = "" }, { idempotencyKey }) =>
        call(speak, { idempotencyKey, text }).pipe(
          Effect.map(({ audio }) => goto("deliver", { audio }))
        ),
    },
    deliver: {
      label: "Deliver it",
      next: ["delivered"],
      calls: [deliver],
      run: ({ audio = "", text = "" }, { idempotencyKey }) =>
        call(deliver, { audio, idempotencyKey, text }).pipe(
          Effect.as(goto("delivered"))
        ),
    },
    delivered: "end",
    nothing: "end",
  },
});

// The schedule: the stock `cron` worker fires it, and the console lists it. Calling
// `briefing::morning` with `{}` starts one now.
export const job = schedule(
  {
    cron: morning,
    description: "Starts the morning briefing.",
    id: "briefing::morning",
  },
  ({ scheduled }) =>
    briefing
      .start(scheduled.toISOString(), { fire: scheduled.toISOString() })
      .pipe(Effect.asVoid, Effect.orDie)
);

/** The worker's functions. Its `main.ts`: `runMain(BriefingLive.pipe(Layer.provide(layer({ … }))))`. */
export const BriefingLive = job.layer.pipe(Layer.provideMerge(briefing.layer));
