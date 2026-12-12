// The worker on a test engine with web-sessions standing in: its run and register functions
// record what they were asked and answer what the test says, so a test sees exactly the steps
// and the sentence each function sends, and how each failure comes back. A write run stops at its
// preview unless the intent approves it, as web-sessions' own does. approval-gate with receipts
// stands in too (person-approval's GateStandIn): a save runs only on `gate.allow` of exactly its
// call, made from the agent harness in session `SESSION`.
import { createHash } from "node:crypto";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { engineInfo, GateStandIn } from "person-approval/testing";
import type { Failure } from "web-sessions/contracts";
import { CONTRACT, NotAsAgreed, register, run } from "web-sessions/contracts";

import manifest from "../package.json" with { type: "json" };
import { EgressRoute } from "../src/egress.ts";
import { functions, functionsAddingByForm } from "../src/functions.ts";
import { Vanities } from "../src/profile.ts";
import { settings } from "../src/settings.ts";
import { registered } from "../src/site.ts";

export type RunInput = typeof run.input.Type;
type RunAnswer = Effect.Effect<typeof run.output.Type, typeof Failure.Type>;

export const PROFILE_LINK = "https://www.linkedin.com/in/example-person-000/";

/** The agent's session: the person's allow is kept for it. */
export const SESSION = "s_1";

/** Call options of the agent harness releasing a call it held for the person in `SESSION`. */
export const fromSession = { metadata: { __harness_session: SESSION } };

/** The stand-in's digest of a preview: its name and what the form showed there. */
export const digestOf = (
  as: string,
  shown: Readonly<Record<string, string | null>>
) => createHash("sha256").update(JSON.stringify({ as, shown })).digest("hex");

/**
 * A write run at its preview, as web-sessions answers: stopped there with the digest when the
 * intent approves nothing for it, NotAsAgreed when it approves another digest, else on to the
 * end. `shown` is what the form shows at the preview, the same fields empty by default.
 */
export const atPreview = (
  input: RunInput,
  shown?: Readonly<Record<string, string | null>>
): RunAnswer | undefined => {
  const index = input.steps.findIndex((s) => s.do === "preview");
  const step = input.steps[index];
  if (input.intent === "read" || step?.do !== "preview") {
    return undefined;
  }
  const read =
    shown ?? Object.fromEntries(Object.keys(step.fields).map((k) => [k, null]));
  const digest = digestOf(step.as, read);
  const approved = input.intent.approved?.[step.as];
  if (approved === undefined) {
    return Effect.succeed({
      account: input.account ?? "personal",
      previews: { [step.as]: digest },
      results: { [step.as]: read },
      stopped: "preview" as const,
    });
  }
  return approved === digest
    ? undefined
    : Effect.fail(
        new NotAsAgreed({
          expected: "the preview the person approved",
          found: "a page that differs from it",
          site: input.site,
          step: index + 1,
        })
      );
};

/** What web-sessions answers by default: the profile's address for /in/me/, nothing else read. */
export const plain = (input: RunInput): RunAnswer =>
  atPreview(input) ??
  Effect.succeed({
    account: input.account ?? "personal",
    results: input.steps.some((s) => s.do === "go" && s.path === "/in/me/")
      ? { me: { link: PROFILE_LINK } }
      : {},
  });

export const harness = (
  answer: (input: RunInput, plainAnswer: typeof plain) => RunAnswer = plain,
  options: {
    readonly pace_ms?: number;
    readonly save_wait_ms?: number;
    /** Which worker the test's calls come from: the agent harness unless it says otherwise. */
    readonly caller?: string;
    /** The egress route the machine names, as LINKEDIN_EGRESS_ROUTE would; none by default. */
    readonly egress?: string;
    /** Whether runs may leave from the engine's own address, as LINKEDIN_ALLOW_ENGINE_ADDRESS=1 says; yes by default. */
    readonly engineAddress?: boolean;
    /** Serve adding a role or a school through LinkedIn's form, which the worker refuses. */
    readonly addsByForm?: boolean;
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
          options.addsByForm === true ? functionsAddingByForm : functions,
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

/** The writes the person approved: the second call of each change. */
export const saves = (runs: readonly RunInput[]) =>
  runs.filter((r) => r.intent !== "read" && r.intent.approved !== undefined);
