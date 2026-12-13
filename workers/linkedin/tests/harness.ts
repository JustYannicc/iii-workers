// The worker on a test engine with web-sessions standing in: its run and register functions
// record what they were asked and answer what the test says, so a test sees exactly the steps
// and the sentence each function sends, and how each failure comes back. A write run without an
// approved intent stops at its preview and answers what the form shows there, as web-sessions'
// own does; one with an approved intent (built by approvedWrite) goes on to the end. The stand-in
// cannot recompute web-sessions' digest: that comparison is proven in stand-in.test.ts, on
// web-sessions' own handlers. approval-gate with receipts stands in too (person-approval's
// GateStandIn): a save runs only on `gate.allow` of exactly its call, made from the agent harness
// in session `SESSION`.
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { engineInfo, GateStandIn } from "person-approval/testing";
import type { Failure } from "web-sessions/contracts";
import { CONTRACT, register, run } from "web-sessions/contracts";
import type { Field, Step } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };
import { EgressRoute } from "../src/egress.ts";
import { functions } from "../src/functions.ts";
import { Vanities } from "../src/profile.ts";
import { settings } from "../src/settings.ts";
import { registered } from "../src/site.ts";

export type RunInput = typeof run.input.Type;
type RunAnswer = Effect.Effect<typeof run.output.Type, typeof Failure.Type>;

/** What a form was sent with, by selector: an attribute's value, or "" for a box sent ticked. */
export type Sent = Readonly<Record<string, string | null>>;

export const PROFILE_LINK = "https://www.linkedin.com/in/example-person-000/";

/** The agent's session: the person's allow is kept for it. */
export const SESSION = "s_1";

/** Call options of the agent harness releasing a call it held for the person in `SESSION`. */
export const fromSession = { metadata: { __harness_session: SESSION } };

const cssOf = (step: Step) =>
  "target" in step && "css" in step.target ? step.target.css : undefined;

/**
 * What a field reads once `steps` ran on a form sent as `sent`: a typed or chosen value, a box or
 * switch turned over by each click (a radio button checked by one), else what the form was sent.
 */
const reads = (steps: readonly Step[], sent: Sent) => {
  const typed = new Map<string, string>();
  const clicks = new Map<string, number>();
  for (const step of steps) {
    const css = cssOf(step);
    if (css === undefined) {
      continue;
    }
    if (step.do === "fill") {
      typed.set(css, step.value);
    } else if (step.do === "choose") {
      typed.set(css, step.option);
    } else if (step.do === "click") {
      clicks.set(css, (clicks.get(css) ?? 0) + 1);
    }
  }
  return (field: Field): string | null => {
    const was = sent[field.css] ?? null;
    if (field.prop === "value") {
      return typed.get(field.css) ?? was;
    }
    if (field.prop === "checked") {
      const turned = clicks.get(field.css) ?? 0;
      const radio = field.css.includes('type="radio"');
      const on =
        radio && turned > 0 ? true : (was !== null) !== (turned % 2 === 1);
      return String(on);
    }
    return was;
  };
};

/** What the preview of a write run reads, once the steps before it ran on a form sent as `sent`. */
export const shownAt = (input: RunInput, sent: Sent = {}) => {
  const index = input.steps.findIndex((s) => s.do === "preview");
  const step = input.steps[index];
  const read = reads(input.steps.slice(0, index), sent);
  return step?.do === "preview"
    ? {
        as: step.as,
        shown: Object.fromEntries(
          Object.entries(step.fields).map(([name, f]) => [name, read(f)])
        ),
      }
    : null;
};

/**
 * A write run at its preview, as web-sessions answers: stopped there with what the form shows
 * when the intent approves nothing, else on to the end. `shown` is what the form shows at the
 * preview; by default what the steps before it left on a form sent as `sent`.
 */
export const atPreview = (
  input: RunInput,
  shown?: Readonly<Record<string, string | null>>,
  sent: Sent = {}
): RunAnswer | undefined => {
  const at = shownAt(input, sent);
  if (input.intent === "read" || at === null) {
    return undefined;
  }
  if (input.intent.approved !== undefined) {
    return Effect.succeed({
      account: input.account ?? "personal",
      results: {},
    });
  }
  return Effect.succeed({
    account: input.account ?? "personal",
    results: { [at.as]: shown ?? at.shown },
    stopped: "preview" as const,
  });
};

/**
 * What web-sessions answers by default: the profile's address for /in/me/, a form's fields as it
 * was sent (`sent`, by selector), and a write stopped at its preview or run to the end.
 */
export const plain = (input: RunInput, sent: Sent = {}): RunAnswer => {
  const write = atPreview(input, undefined, sent);
  if (write !== undefined) {
    return write;
  }
  const form = input.steps.find((s) => s.do === "read" && s.as === "form");
  const results: Record<string, Readonly<Record<string, string | null>>> = {};
  if (input.steps.some((s) => s.do === "go" && s.path === "/in/me/")) {
    results.me = { link: PROFILE_LINK };
  }
  if (form?.do === "read") {
    results.form = Object.fromEntries(
      Object.entries(form.fields).map(([k, f]) => [k, sent[f.css] ?? null])
    );
  }
  return Effect.succeed({ account: input.account ?? "personal", results });
};

/** web-sessions on forms sent as `sent`: what a read finds, and what a preview reads after the steps. */
export const formShows = (sent: Sent) => (input: RunInput) =>
  plain(input, sent);

export const harness = (
  answer: (input: RunInput, plainAnswer: typeof plain) => RunAnswer = (input) =>
    plain(input),
  options: {
    readonly pace_ms?: number;
    readonly save_wait_ms?: number;
    /** Which worker the test's calls come from: the agent harness unless it says otherwise. */
    readonly caller?: string;
    /** The egress route the machine names, as LINKEDIN_EGRESS_ROUTE would; none by default. */
    readonly egress?: string;
    /** Whether runs may leave from the engine's own address, as LINKEDIN_ALLOW_ENGINE_ADDRESS=1 says; yes by default. */
    readonly engineAddress?: boolean;
  } = {}
) => {
  const gate = new GateStandIn();
  const runs: RunInput[] = [];
  const registrations: (typeof register.input.Type)[] = [];
  const events: WideEvent[] = [];
  // The stand-ins are served before LinkedIn registers, as web-sessions would be running first.
  const worker = registered
    .pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          functions,
          serve(
            implement(run, (input) => {
              runs.push(input);
              return answer(input, plain);
            }),
            implement(register, (site) => {
              registrations.push(site);
              return Effect.succeed({ contract: CONTRACT, site: site.id });
            }),
            gate.consume,
            engineInfo(true)
          )
        )
      )
    )
    .pipe(
      Layer.provide(
        Layer.mergeAll(
          settings.of({
            pace_ms: options.pace_ms ?? 5000,
            save_wait_ms: options.save_wait_ms ?? 15_000,
          }),
          Vanities.layer,
          Layer.succeed(EgressRoute, {
            engineAddress: options.engineAddress ?? true,
            route: options.egress ?? "",
          })
        )
      ),
      Layer.provideMerge(
        testLayer({
          caller: { worker: options.caller ?? "harness" },
          name: manifest.name,
          onEvent: (event) => {
            events.push(event);
          },
        })
      )
    );
  const go = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(worker)));
  return { events, gate, go, registrations, runs };
};

/** The writes among the runs: what web-sessions was told would change. */
export const writes = (runs: readonly RunInput[]) =>
  runs.filter((r) => r.intent !== "read");

/** The writes the person approved: the save of each change, built by approvedWrite. */
export const saves = (runs: readonly RunInput[]) =>
  runs.filter((r) => r.intent !== "read" && r.intent.approved !== undefined);
