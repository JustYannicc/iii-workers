// An engine's answers for the tests, shaped as a real one gave them (iii 0.28): the guestbook, a
// flow on a schedule, a flow another app's event starts, an app with web addresses, and iii's own.
import { Effect } from "effect";
import { CallFailed } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import type { FlowPicture } from "iii-effect-flow/picture";

import type { Snapshot } from "../src/engine.ts";

/** 24 December 2026, 13:00 UTC. */
export const NOW = Date.UTC(2026, 11, 24, 13);

const fn = (
  worker_name: string,
  function_id: string,
  more: Partial<Snapshot["functions"][number]> = {}
): Snapshot["functions"][number] => ({
  description: null,
  function_id,
  namespace: "default",
  worker_name,
  ...more,
});

const on = (
  function_id: string,
  worker_name: string,
  target: string,
  more: Partial<Snapshot["observers"][number]> = {}
): Snapshot["observers"][number] => ({
  args: {},
  filters: {},
  function_id,
  namespace: "default",
  state: "active",
  target: { function_id: target, namespace: "default" },
  worker: { worker_name },
  ...more,
});

const briefing: FlowPicture = {
  description: "Writes and delivers the morning briefing",
  id: "briefing",
  stages: [
    {
      calls: ["guestbook::greet"],
      kind: "work",
      label: "Gather what was published",
      name: "gather",
      next: ["wait", "nothing"],
      on_fail: "nothing",
    },
    {
      calls: [],
      kind: "wait",
      label: "Wait for breakfast",
      name: "wait",
      next: ["ask"],
    },
    {
      calls: [],
      kind: "ask",
      label: "Read it aloud?",
      name: "ask",
      next: ["gather", "delivered"],
    },
    { calls: [], kind: "end", name: "delivered", next: [] },
    { calls: [], kind: "end", name: "nothing", next: [] },
  ],
  start: "gather",
};

export const snapshot: Snapshot = {
  at: NOW,
  functions: [
    fn("guestbook", "guestbook::greet", {
      description:
        "Greets the given name and shows it. Used to check the engine end to end.",
      metadata: { read_only: true },
    }),
    fn("guestbook", "guestbook::compose", {
      description: "Asks a model for a greeting.",
      metadata: { on_behalf: "nobody_else" },
    }),
    fn("guestbook", "guestbook::on-greeted", {
      description: "Called by guestbook each time it greets someone.",
      private: true,
    }),
    fn("guestbook", "guestbook::on-config-change", {
      metadata: { internal: true },
    }),
    fn("guestbook", "guestbook::ui-content", { metadata: { internal: true } }),
    fn("guestbook", "guestbook::page::rows", { metadata: { callers: "app" } }),
    fn("briefing", "briefing::get", {
      metadata: { flow: briefing, read_only: true },
    }),
    fn("briefing", "briefing::list", { metadata: { read_only: true } }),
    fn("briefing", "briefing::gather", { metadata: { internal: true } }),
    fn("briefing", "briefing::tick", {
      description:
        "Writes the briefing: the net, on a timer. (cron 0,30 * * * * * UTC; observes 0,30 * * * * * UTC)",
    }),
    fn("briefing", "briefing::morning", {
      description:
        "Starts the morning briefing. (cron 0 30 6 * * * America/Chicago; observes 0 30 11,12 * * * UTC)",
    }),
    fn("expenses", "expenses::on-expense", {
      description: "Starts paying an expense that was submitted.",
    }),
    fn("expenses", "expenses::on-greeted", { metadata: { internal: true } }),
    fn("door", "door::open", {
      description: "Answers the door (POST /door/:who).",
    }),
    fn("cron", "cron::on-tick", {
      metadata: { title: "A scheduled time came" },
      private: true,
    }),
    fn("browser:1", "iii::ade::live"),
  ],
  observers: [
    on("cron::on-tick", "briefing", "briefing::tick", {
      args: { expression: "0,30 * * * * *" },
    }),
    on("cron::on-tick", "briefing", "briefing::morning", {
      args: { expression: "0 30 11,12 * * *" },
    }),
    on("http::on-request", "door", "door::open", {
      args: { method: "post", path: "/door/:who" },
    }),
    on("guestbook::on-greeted", "expenses", "expenses::on-greeted"),
    on("guestbook::on-greeted", "expenses", "expenses::on-greeted", {
      filters: { "input.name": { $eq: "Ada" } },
    }),
    on("forms::on-sent", "expenses", "expenses::on-expense", {
      state: "pending",
    }),
    on("ade::ui::asset", "guestbook", "guestbook::ui-content"),
    on("engine::on-workers-changed", "door", "door::open"),
    on("guestbook::on-greeted", "browser:1", "iii::ade::live"),
    on(
      "configuration::on-updated",
      "guestbook",
      "guestbook::on-config-change",
      {
        filters: { $and: [{ "input.id": { $eq: "default-guestbook" } }] },
      }
    ),
  ],
  schedules: undefined,
  skills: new Map([["door", "Use it to answer the door. Not for windows."]]),
  workers: [
    { connected_at_ms: NOW - 1000, description: "Greets.", name: "guestbook" },
    { description: "Example flow.", name: "briefing" },
    { description: "Pays expenses.", name: "expenses" },
    { description: null, name: "door" },
    { description: null, name: "cron", runtime: "rust" },
    { description: "Usage.", name: "iii-telemetry", runtime: "engine" },
    { name: "iii-call-7" },
    { name: "browser:1", runtime: "browser" },
  ].map((worker) => ({ namespace: "default", ...worker })),
};

/** An engine that answers with `snapshot`, but where `answers` says otherwise by function id. */
export const engine =
  (
    answers: Readonly<Record<string, Effect.Effect<unknown, CallFailed>>> = {}
  ): NonNullable<TestLayerOptions["intercept"]> =>
  ({ functionId }, proceed) => {
    const own = answers[functionId];
    if (own !== undefined) {
      return own;
    }
    switch (functionId) {
      case "engine::functions::list": {
        const extra = Object.keys(answers).map((id) => fn("stock", id));
        return Effect.succeed({
          functions: [...snapshot.functions, ...extra],
        });
      }
      case "engine::workers::list": {
        return Effect.succeed({ workers: snapshot.workers });
      }
      case "engine::observers::list": {
        return Effect.succeed({ observers: snapshot.observers });
      }
      default: {
        return proceed;
      }
    }
  };

/** A call another worker answers with a failure. */
export const fails = (functionId: string) =>
  Effect.fail(
    new CallFailed({ code: "TIMEOUT", functionId, message: "no answer" })
  );
