// Running a service worker's steps in a signed-in tab, at a person's pace, inside the site.
import { Effect, Option, Schedule, Schema } from "effect";

import { GUEST } from "./account-of.ts";
import type { BrowserFailed, Tab } from "./browser.ts";
import { NotAllowed, NotAsAgreed, PageChanged } from "./contracts.ts";
import type {
  Intent,
  NeedsPerson,
  Site,
  SiteUnavailable,
  Step,
  Target,
  TooFast,
} from "./contracts.ts";
import { json } from "./json-step.ts";
import { Pace } from "./pace.ts";
import { atPreview, digestOf } from "./preview.ts";
import { pageUrl } from "./rules.ts";
import { inspect } from "./session.ts";
import type { Saved } from "./store.ts";
import { withhold } from "./withhold.ts";

export interface Turn {
  readonly gapMs: number;
  readonly mostWaitMs: number;
}

const describe = (target: Target) =>
  "css" in target
    ? `an element matching ${target.css}`
    : `something reading "${target.text}"`;

/** Looks for a target for up to `ms`, as the page renders; none after that. */
const awaitTarget = (tab: Tab, target: Target, select: boolean, ms: number) =>
  tab.locate(target, select).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail("absent" as const),
        onSome: Effect.succeed,
      })
    ),
    Effect.retry({
      schedule: Schedule.spaced(250),
      times: Math.max(0, Math.floor(ms / 250)),
      while: (e) => e === "absent",
    }),
    Effect.map(Option.some),
    Effect.catchIf(
      (e) => e === "absent",
      () => Effect.succeed(Option.none())
    )
  );

const awaitGone = (tab: Tab, target: Target, ms: number) =>
  tab.locate(target, false).pipe(
    Effect.flatMap((found) =>
      Option.isSome(found) ? Effect.fail("present" as const) : Effect.void
    ),
    Effect.retry({
      schedule: Schedule.spaced(250),
      times: Math.max(0, Math.floor(ms / 250)),
      while: (e) => e === "present",
    }),
    Effect.as(true),
    Effect.catchIf(
      (e) => e === "present",
      () => Effect.succeed(false)
    )
  );

/** What a step needs besides itself: the tab, whose account it is, and the turn it takes. */
export interface Run {
  readonly tab: Tab;
  readonly site: Site;
  readonly account: string;
  /** Takes the account's next turn at the site; every page load and JSON call takes one. */
  readonly take: Effect.Effect<void, TooFast>;
  readonly saved: Saved;
  readonly gapMs: number;
  /** Signed out by design: a visitor's run. */
  readonly visitor: boolean;
  /** The tokens this run's json steps sent, to withhold from what it returns. */
  readonly used: string[];
  /** PageChanged for the step at `index` (numbered from 1 for the caller). */
  readonly changed: (index: number, expected: string) => PageChanged;
}

/** A read, preview or json step's result, under its `as`; nothing for the other steps. */
type Result =
  | {
      readonly as: string;
      readonly value: Schema.Json;
      readonly preview?: true;
    }
  | undefined;

export type StepOf<K extends Step["do"]> = Extract<Step, { readonly do: K }>;

const go = (r: Run, step: StepOf<"go">) =>
  Effect.gen(function* goStep() {
    const url = yield* pageUrl(r.site, step.path);
    yield* r.take;
    yield* r.tab.go(url);
    // Where it landed is checked before what it shows: inspect refuses another site.
    yield* inspect(r.tab, r.site, r.account, r.visitor);
  });

const click = (r: Run, step: StepOf<"click">, index: number) =>
  Effect.gen(function* clickStep() {
    const at = yield* awaitTarget(r.tab, step.target, false, 5000);
    if (Option.isNone(at)) {
      return yield* r.changed(index, describe(step.target));
    }
    yield* r.tab.click(at.value);
    return yield* inspect(r.tab, r.site, r.account, r.visitor);
  });

/**
 * A step that touches the page first checks the page is still the site's. An opaque origin
 * (`null`: a blank tab, a sandboxed page) is not the site either.
 */
const stillOnSite = (r: Run) =>
  r.tab.probe({}).pipe(
    Effect.flatMap((seen) =>
      r.site.origins.includes(seen.origin)
        ? Effect.void
        : Effect.fail(
            new NotAllowed({
              reason: `the page went to ${seen.origin}, which is not one of the site's origins; nothing more was done there`,
              site: r.site.id,
            })
          )
    )
  );

const fill = (r: Run, step: StepOf<"fill">, index: number) =>
  Effect.gen(function* fillStep() {
    const at = yield* awaitTarget(r.tab, step.target, false, 5000);
    if (Option.isNone(at)) {
      return yield* r.changed(index, describe(step.target));
    }
    yield* r.tab.click(at.value);
    // Select what the field holds, so typing replaces it.
    yield* r.tab.locate(step.target, true);
    // Checked again right before the keys go in: the field may have taken seconds to appear,
    // and a redirect can have landed meanwhile.
    yield* stillOnSite(r);
    return yield* r.tab.type(step.value);
  });

const choose = (r: Run, step: StepOf<"choose">, index: number) =>
  Effect.gen(function* chooseStep() {
    const chosen = yield* r.tab.choose(step.target, step.option);
    return yield* chosen
      ? Effect.void
      : Effect.fail(
          r.changed(
            index,
            `${describe(step.target)} with the option ${step.option}`
          )
        );
  });

const press = (r: Run, step: StepOf<"press">) =>
  Effect.gen(function* pressStep() {
    yield* r.tab.press(step.key);
    return yield* inspect(r.tab, r.site, r.account, r.visitor);
  });

const wait = (r: Run, step: StepOf<"wait">, index: number) =>
  Effect.gen(function* waitStep() {
    const ms = step.timeout_ms ?? 10_000;
    const ok =
      step.gone === true
        ? yield* awaitGone(r.tab, step.target, ms)
        : Option.isSome(yield* awaitTarget(r.tab, step.target, false, ms));
    const missing = inspect(r.tab, r.site, r.account, r.visitor).pipe(
      Effect.andThen(
        Effect.fail(
          r.changed(
            index,
            `${describe(step.target)} to ${step.gone === true ? "go away" : "appear"}`
          )
        )
      )
    );
    return yield* ok ? Effect.void : missing;
  });

const read = (r: Run, step: Omit<StepOf<"read">, "do">, index: number) =>
  Effect.gen(function* readStep() {
    const value = yield* r.tab.read(step.each, step.fields);
    const nothing =
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.values(value).every((v) => v === null);
    if (nothing) {
      yield* inspect(r.tab, r.site, r.account, r.visitor);
      return yield* r.changed(
        index,
        `the fields ${Object.keys(step.fields).join(", ")}`
      );
    }
    return { as: step.as, value };
  });

const TextField = Schema.Struct({ text: Schema.String });

/** What withholding left of a text. */
const withheldText = (value: Schema.Json): string =>
  typeof value === "string" ? value : "[withheld]";

const norm = (s: string) => s.replaceAll(/\s+/gu, " ").trim().toLowerCase();

const expectText = (r: Run, step: StepOf<"expect">, index: number) =>
  Effect.gen(function* expectStep() {
    const value = yield* r.tab.read(undefined, { text: { css: step.css } });
    const found = Option.getOrUndefined(
      Schema.decodeUnknownOption(TextField)(value)
    )?.text;
    if (found === undefined) {
      yield* inspect(r.tab, r.site, r.account, r.visitor);
      return yield* r.changed(index, `an element matching ${step.css}`);
    }
    const ok =
      step.equals === true
        ? norm(found) === norm(step.text)
        : norm(found).includes(norm(step.text));
    return ok
      ? undefined
      : yield* new NotAsAgreed({
          expected: step.text,
          // What the page said instead goes back to the caller: withheld like any result.
          found: withheldText(withhold([r.saved], found.slice(0, 200), r.used)),
          site: r.site.id,
          step: index + 1,
        });
  });

const runStep = (
  r: Run,
  step: Step,
  index: number
): Effect.Effect<
  Result,
  | NotAllowed
  | NotAsAgreed
  | PageChanged
  | NeedsPerson
  | BrowserFailed
  | TooFast
  | SiteUnavailable
> => {
  switch (step.do) {
    case "go": {
      return Effect.as(go(r, step), undefined);
    }
    case "click": {
      return Effect.as(click(r, step, index), undefined);
    }
    case "fill": {
      return Effect.as(fill(r, step, index), undefined);
    }
    case "choose": {
      return Effect.as(choose(r, step, index), undefined);
    }
    case "press": {
      return Effect.as(press(r, step), undefined);
    }
    case "wait": {
      return Effect.as(wait(r, step, index), undefined);
    }
    case "read": {
      return read(r, step, index);
    }
    case "preview": {
      return read(r, step, index).pipe(
        Effect.map((res) => ({ ...res, preview: true as const }))
      );
    }
    case "expect": {
      return Effect.as(expectText(r, step, index), undefined);
    }
    case "json": {
      return json(r, step);
    }
    default: {
      return step satisfies never;
    }
  }
};

/**
 * Every read, preview and json step's result under its `as`, each preview's digest, and whether
 * the run stopped at a preview that waits for the person's approval.
 */
export const runSteps = (
  tab: Tab,
  site: Site,
  account: string,
  steps: readonly Step[],
  turn: Turn,
  saved: Saved,
  used: string[] = [],
  intent: Intent = "read"
) =>
  Effect.gen(function* run() {
    const pace = yield* Pace;
    const results: Record<string, Schema.Json> = {};
    const previews: Record<string, string> = {};
    const r: Run = {
      account,
      changed: (index, expected) =>
        new PageChanged({ expected, site: site.id, step: index + 1 }),
      gapMs: turn.gapMs,
      saved,
      used,
      visitor: account === GUEST,
      site,
      tab,
      take: pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs),
    };
    for (const [index, step] of steps.entries()) {
      if (step.do !== "go") {
        yield* stillOnSite(r);
      }
      const result: Result = yield* runStep(r, step, index);
      if (result === undefined) {
        continue;
      }
      results[result.as] = result.value;
      if (result.preview === true) {
        const digest = digestOf({
          account,
          as: result.as,
          site: site.id,
          steps,
          value: result.value,
          write: intent === "read" ? "" : intent.write,
        });
        previews[result.as] = digest;
        const next = atPreview(intent, site.id, index + 1, result.as, digest);
        if (next === "stop") {
          return { previews, results, stopped: true };
        }
        if (next !== "go") {
          return yield* next;
        }
      }
    }
    return { previews, results, stopped: false };
  });
