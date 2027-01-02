// Running a service worker's steps in a signed-in tab, at a person's pace, inside the site.
import { Effect, Option, Schedule, Schema } from "effect";
import { constUndefined } from "effect/Function";

import { GUEST } from "./account-of.ts";
import { atTheClick, buttonAt } from "./at-the-click.ts";
import type { ReadBefore } from "./at-the-click.ts";
import type { BrowserFailed, Tab } from "./browser.ts";
import {
  MaybeDone,
  NeedsPerson,
  NotAllowed,
  NotAsAgreed,
  PageChanged,
} from "./contracts.ts";
import type {
  Intent,
  Site,
  SiteUnavailable,
  Step,
  Target,
  TooFast,
} from "./contracts.ts";
import { openFragment } from "./fragment.ts";
import { json } from "./json-step.ts";
import { Pace } from "./pace.ts";
import { atPreview } from "./preview.ts";
import { pageUrl } from "./rules.ts";
import { capture, inspect } from "./session.ts";
import { acts, commitsAt, termFields } from "./step-shape.ts";
import type { Saved } from "./store.ts";
import type { Undo } from "./tokens.ts";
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
  /**
   * The committing step, once the page was compared with what the person approved and the approval
   * was spent: a target gets one look and is never waited for, since a page that changes during a
   * wait is compared with nothing any more.
   */
  readonly committing: boolean;
  readonly button?: string | undefined;
  /** Signed out by design: a visitor's run. */
  readonly visitor: boolean;
  /** The tokens this run's json steps sent, to withhold from what it returns. */
  readonly used: string[];
  /** The tab's session as it is now; undefined when it cannot be read. */
  readonly snapshot: Effect.Effect<Saved | undefined>;
  /** The session to go back to when a json step gets no token. */
  readonly undo: Undo;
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

const go = (r: Run, step: StepOf<"go">, requirePage = false) =>
  Effect.gen(function* goStep() {
    const url = yield* pageUrl(r.site, step.path);
    yield* r.take;
    yield* r.tab.go(url);
    // Where it landed is checked before what it shows: inspect refuses another site.
    yield* inspect(r.tab, r.site, r.account, r.visitor, requirePage);
  });

/**
 * Where a click reaches the target, looked for up to five seconds as the page renders, or once at
 * the committing step: a target that is absent, disabled or covered then fails the step before
 * anything is clicked.
 */
const reach = (r: Run, target: Target, index: number) =>
  r.tab.locate(target, false, r.button).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(r.changed(index, describe(target))),
        onSome: (at) =>
          at.blocked === undefined
            ? Effect.succeed(at)
            : Effect.fail(
                r.changed(
                  index,
                  `${describe(target)} to click, but it is ${at.blocked}`
                )
              ),
      })
    ),
    Effect.retry({
      schedule: Schedule.spaced(250),
      times: r.committing ? 0 : 20,
      while: (e) => e._tag === "PageChanged",
    })
  );

/** Waits until a step that clicks reaches its target; any other step has none to reach. */
const reachable = (r: Run, step: Step, index: number) =>
  step.do === "click" || step.do === "fill"
    ? Effect.asVoid(reach(r, step.target, index))
    : Effect.void;

const click = (r: Run, step: StepOf<"click">, index: number) =>
  Effect.gen(function* clickStep() {
    yield* r.tab.click(yield* reach(r, step.target, index));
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

/** A first fragment, like a first go, can start on a cookie-only session's blank tab. */
const openHomeIfNeeded = (r: Run, start: Step | undefined) => {
  if (start === undefined || start.do === "go" || start.do === "json") {
    return Effect.void;
  }
  const home = { do: "go", path: "/" } as const;
  return start.do === "fragment"
    ? go(r, home, true)
    : stillOnSite(r).pipe(Effect.andThen(go(r, home)));
};

const fill = (r: Run, step: StepOf<"fill">, index: number) =>
  Effect.gen(function* fillStep() {
    yield* r.tab.click(yield* reach(r, step.target, index));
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

/** How many elements a field matched when they did not all read the same (or none). */
const Matched = Schema.Struct({ matched: Schema.Int });

const read = (
  r: Run,
  step: Omit<StepOf<"read">, "do">,
  index: number,
  single: readonly string[] = []
) =>
  Effect.gen(function* readStep() {
    const value = yield* r.tab.read(step.each, step.fields, single);
    // What a person pays, or to whom it goes, reads the same wherever the page has it.
    for (const name of single) {
      const field = step.fields[name];
      const found = Schema.decodeUnknownOption(
        Schema.Struct({ [name]: Matched })
      )(value);
      if (Option.isSome(found) && field !== undefined) {
        const n = found.value[name]?.matched ?? 0;
        return yield* r.changed(
          index,
          n === 0
            ? `${field.css} for ${name}`
            : `one text in every ${field.css} for ${name}, not ${n} that differ`
        );
      }
    }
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
    case "fragment": {
      return Effect.as(openFragment(r, step.fragment), undefined);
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
      return read(r, step, index, termFields(step)).pipe(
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

type StepFailure = Effect.Error<ReturnType<typeof runStep>>;

/**
 * What of the run has acted: whether the committing step has (set the moment it clicks, types,
 * presses or sends), and every acting step that began, numbered from 1.
 */
interface Acting {
  acted: boolean;
  readonly steps: number[];
}

/**
 * The tab the committing step acts in, which notes the moment it acts: a click, typing, a key, an
 * option picked, or for a json step its own call (not a token fetched before it).
 */
const watched = (tab: Tab, step: Step, acting: Acting): Tab => {
  const act =
    <A extends readonly unknown[], B>(f: (...args: A) => B) =>
    (...args: A) => {
      acting.acted = true;
      return f(...args);
    };
  return {
    ...tab,
    choose: act(tab.choose),
    click: act(tab.click),
    go: step.do === "go" ? act(tab.go) : tab.go,
    fetch: (method, url, body, options) => {
      if (
        step.do === "json" &&
        method === step.method &&
        new URL(url).pathname === step.path.split("?")[0]
      ) {
        acting.acted = true;
      }
      return tab.fetch(method, url, body, options);
    },
    press: act(tab.press),
    type: act(tab.type),
  };
};

/** A failure that names the steps that had acted before it, where its kind can say so. */
const withActed = <F extends StepFailure>(
  failure: F,
  acted: readonly number[]
): F | NeedsPerson | PageChanged | NotAsAgreed => {
  const steps = [...acted];
  if (steps.length === 0) {
    return failure;
  }
  if (
    failure._tag === "NeedsPerson" &&
    failure.why !== "payment_confirmation"
  ) {
    return new NeedsPerson({
      account: failure.account,
      acted: steps,
      fix: failure.fix,
      site: failure.site,
      why: failure.why,
    });
  }
  if (failure._tag === "PageChanged") {
    return new PageChanged({
      acted: steps,
      expected: failure.expected,
      site: failure.site,
      step: failure.step,
    });
  }
  if (failure._tag === "NotAsAgreed") {
    return new NotAsAgreed({
      acted: steps,
      expected: failure.expected,
      found: failure.found,
      site: failure.site,
      step: failure.step,
    });
  }
  return failure;
};

/**
 * A failure as the caller hears it. Once the committing step has acted, anything that stops the
 * run is MaybeDone: the write may have happened. Before that, nothing was done and the failure
 * is passed on, as is a payment waiting for the person, which is how a committed payment often
 * goes on. A failure that needs the person keeps its reason, so the account is marked.
 */
const asCommitted = (
  site: string,
  commit: number | undefined,
  index: number,
  acting: Acting,
  failure: StepFailure
): Effect.Effect<never, StepFailure | MaybeDone> => {
  const untouched =
    commit === undefined ||
    index < commit ||
    (index === commit && !acting.acted) ||
    (failure._tag === "NeedsPerson" && failure.why === "payment_confirmation");
  if (untouched) {
    // Steps that acted before it (a cart built, a coupon applied) are named, so a sign-out is
    // never renewed and the run never repeated on its own, and the caller knows what to read back.
    // A commit that found the page changed did nothing, so there is nothing of it to read back.
    const nothingDone = index === commit && failure._tag === "PageChanged";
    return Effect.fail(
      withActed(
        failure,
        nothingDone
          ? acting.steps.filter((step) => step !== commit + 1)
          : acting.steps
      )
    );
  }
  const at = { committed: commit + 1, site, step: index + 1 };
  if (
    failure._tag === "NeedsPerson" &&
    failure.why !== "payment_confirmation"
  ) {
    return Effect.fail(
      new MaybeDone({
        ...at,
        cause: `NeedsPerson ${failure.why}`,
        needs: failure.why,
      })
    );
  }
  return Effect.fail(new MaybeDone({ ...at, cause: failure._tag }));
};

/**
 * Every read, preview and json step's result under its `as`, and whether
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
  intent: Intent = "read",
  /** Spends the approval's nonce right before the commit acts; false when it was spent before. */
  spendOnce?: Effect.Effect<boolean, SiteUnavailable | NotAllowed>,
  undo?: Undo
) =>
  Effect.gen(function* run() {
    const pace = yield* Pace;
    const results: Record<string, Schema.Json> = {};
    const r: Run = {
      account,
      changed: (index, expected) =>
        new PageChanged({ expected, site: site.id, step: index + 1 }),
      committing: false,
      gapMs: turn.gapMs,
      saved,
      snapshot: capture(tab, saved, site).pipe(
        Effect.orElseSucceed(constUndefined),
        Effect.provideService(Pace, pace)
      ),
      undo: undo ?? { failed: false },
      used,
      visitor: account === GUEST,
      site,
      tab,
      take: pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs),
    };
    yield* openHomeIfNeeded(r, steps[0]);
    const [commit] = commitsAt(steps);
    const acting: Acting = { acted: false, steps: [] };
    // A preview without an approval stops the run before its committing step, after every
    // preview has been read: the person is shown all of them (the items and the total) at once.
    const waiting = { stop: false };
    // The preview right before the commit, as it was read, checked again at the click.
    let before: ReadBefore | undefined;
    for (const [index, step] of steps.entries()) {
      // Steps before the commit (building the cart) run, and are read by the previews after them.
      if (waiting.stop && index === commit) {
        return { results, stopped: true };
      }
      if (step.do !== "go" && step.do !== "fragment") {
        yield* stillOnSite(r).pipe(
          Effect.catch((error) =>
            asCommitted(site.id, commit, index, acting, error)
          )
        );
      }
      if (index === commit) {
        const reached = reachable(r, step, index);
        yield* atTheClick(tab, site.id, index, before, reached, spendOnce).pipe(
          Effect.catch((error) => Effect.fail(withActed(error, acting.steps)))
        );
      }
      if (acts(step)) {
        acting.steps.push(index + 1);
      }
      const at =
        index === commit
          ? {
              ...r,
              // By now its approval is spent, which the caller cannot see from the page.
              changed: (failedAt: number, expected: string) =>
                r.changed(
                  failedAt,
                  spendOnce === undefined
                    ? expected
                    : `${expected}; nothing was done there, but the approval is used up: ask the person again`
                ),
              button: buttonAt(before),
              committing: true,
              tab: watched(tab, step, acting),
            }
          : r;
      const result: Result = yield* runStep(at, step, index).pipe(
        Effect.catch((error) =>
          asCommitted(site.id, commit, index, acting, error)
        )
      );
      if (result === undefined) {
        continue;
      }
      results[result.as] = result.value;
      if (
        result.preview === true &&
        step.do === "preview" &&
        commit !== undefined &&
        index === commit - 1
      ) {
        const seen = yield* tab
          .probe({})
          .pipe(
            Effect.catch((error) =>
              asCommitted(site.id, commit, index, acting, error)
            )
          );
        before = {
          origin: seen.origin,
          path: seen.path,
          step,
          value: result.value,
        };
      }
      if (result.preview === true && step.do === "preview") {
        const next = atPreview(intent, site, index + 1, step, result.value);
        if (next === "stop") {
          waiting.stop = true;
        } else if (next !== "go") {
          return yield* Effect.fail(withActed(next, acting.steps));
        }
      }
    }
    return { results, stopped: waiting.stop };
  });
