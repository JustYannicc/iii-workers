import { Effect, Layer, Ref, Schedule } from "effect";
import {
  knownCaller,
  EvlogLogger,
  implement,
  observe,
  serve,
} from "iii-effect";

import type { Catalog } from "./catalog.ts";
import { reason, tools, visit } from "./contracts.ts";
import { history } from "./history.ts";
import { refresh } from "./refresh.ts";
import { stepTools } from "./step-tools.ts";

const navigate = ["browser::sessions::start", "browser::navigate"];
const use = [
  "browser::act",
  "browser::elements",
  "browser::run",
  "browser::screenshot",
  "browser::snapshot",
  "browser::dom::read",
  "browser::execute",
  "browser::evaluate",
];
const fields = ["call.id", "call.function_id", "call.namespace"];
const outcome = [
  ...fields,
  "call.arguments.session_id",
  "result.is_error",
  "result.details.ok",
];
const args = { on_error: "fail_open", timeout_ms: 75, priority: 100 };
export const hooks = Layer.effectDiscard(
  Effect.gen(function* register() {
    yield* observe(
      {
        function_id: "harness::hook::on-pre-generate",
        args: { ...args, input: ["generate.tools[].name"] },
      },
      tools,
      { id: "browser-hints-tools" }
    );
    yield* observe(
      {
        function_id: "harness::hook::on-pre-call",
        args: {
          ...args,
          functions: [...navigate, ...use],
          input: [...fields, "call.description"],
        },
      },
      reason,
      { id: "browser-hints-reason" }
    );
    yield* observe(
      {
        function_id: "harness::hook::on-post-call",
        args: {
          ...args,
          functions: navigate,
          input: [
            ...outcome,
            "result.details.session_id",
            "result.details.url",
            "result.details.error",
            "result.details.download",
            "result.content",
          ],
        },
      },
      visit,
      { id: "browser-hints-navigation" }
    );
    yield* observe(
      {
        function_id: "harness::hook::on-post-call",
        args: {
          ...args,
          functions: use,
          input: [
            ...outcome,
            "result.details.url",
            "result.details.page.url",
            "result.details.details.url",
          ],
        },
      },
      visit,
      { id: "browser-hints-use" }
    );
  })
);
const pass = { decision: "continue" } as const;
// A hint is a side matter: without word from the engine on who called, the call goes on without one.
const trusted = Effect.gen(function* fromHarness() {
  const { name, recognition } = yield* knownCaller;
  return recognition === "recognised" && name === "harness";
});
export const handlers = (catalog: Ref.Ref<Catalog>) => {
  const tasks = history();
  const steps = stepTools();
  return serve(
    implement(tools, (input) =>
      Effect.gen(function* limits() {
        if (yield* trusted) {
          steps.set(input, yield* Ref.get(catalog));
        }
        return pass;
      })
    ),
    implement(reason, (input) =>
      Effect.gen(function* note() {
        if (input.call.namespace === "default" && (yield* trusted)) {
          tasks.before(input);
        }
        return pass;
      })
    ),
    implement(visit, (input) =>
      Effect.gen(function* suggest() {
        if (input.call.namespace !== "default" || !(yield* trusted)) {
          return pass;
        }
        const permitted = steps.get(input, yield* Ref.get(catalog));
        const { gap, hint } = tasks.after(input, permitted ?? new Map());
        if (gap) {
          (yield* EvlogLogger).set({
            browser_gap: {
              host: gap.host,
              worker: gap.worker,
              [gap.reason]: 1,
            },
          });
        }
        if (hint === undefined) {
          return pass;
        }
        return {
          ...pass,
          mutations: {
            content: [
              ...(input.result.content ?? []),
              { type: "text", text: hint },
            ],
          },
        };
      })
    )
  );
};
export const advice = Layer.unwrap(
  Effect.gen(function* advise() {
    const catalog = yield* Ref.make<Catalog>(new Map());
    const follow = Layer.effectDiscard(
      refresh.pipe(
        Effect.flatMap((next) => Ref.set(catalog, next)),
        Effect.repeat(Schedule.spaced("30 seconds")),
        Effect.forkScoped
      )
    );
    return Layer.merge(hooks, follow).pipe(
      Layer.provideMerge(handlers(catalog))
    );
  })
);
