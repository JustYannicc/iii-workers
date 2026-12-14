// Where a worker or package swallows the failure of an iii `call(…)` inside something that repeats,
// and says nothing of it: a poll that fails on every turn and is never heard of. Read on the syntax
// tree (source-tree.ts's parser, @babel/traverse's scopes), one worker's or package's `src/` at a
// time. The shapes are in swallowed-loops-forms.ts.
//
// What repeats, and which part runs on every turn: the subject of a pipe and its steps before
// `Effect.forever`, `Effect.repeat(…)` or `Effect.schedule(…)`; the effect `Effect.forever(e)`,
// `Effect.repeat(e, …)` and `Effect.schedule(e, …)` are given; the handler of iii-effect-adapters'
// `schedule(…)` cron and the `poll` of its `changes({ … })`, which it runs on every tick; what
// `Stream.runForEach` runs for a stream made from `reconnects` or `Stream.tick`; and the body of a
// `for (;;)` or `while (true)` in a generator `Effect.gen` runs. `Effect.retry` is no repetition:
// it ends with the failure.
//
// From each of those it follows what runs, as swallowed-loops-unit.ts walks it. A swallow found on
// the way (`Effect.ignore`, a bare `Effect.option`, `Effect.orElseSucceed`, a `catch…` or `orElse`
// handing back only `Effect.void`, `Effect.succeed(…)` or a value) counts when what it swallows
// reaches a `call(…)` the same way, and nothing says the failure first: an `Effect.tapError` or
// `tapCause` earlier in the same pipe (or a helper of the unit's there that taps), a pipe of what
// is swallowed that says it, or a handler that logs. `// Swallowed on purpose: <why>` on the line
// above it (a comment that may go on over the lines after it) lets it be.
//
// What it does not read: what a function outside the unit runs, a method of an object (a service's
// `x.method()`), and a value handed in as a parameter.
import type { NodePath } from "@babel/traverse";
import type { Node } from "@babel/types";

import { child, children } from "./request-path-ast.ts";
import {
  calleeOf,
  inEffectGen,
  isEndless,
  pipeOf,
  repeatedSubject,
  repeatsStep,
  saysStep,
  swallowCall,
  swallowStep,
} from "./swallowed-loops-forms.ts";
import {
  callsImported,
  fromIiiEffect,
  importSource,
  Unit,
} from "./swallowed-loops-unit.ts";
import type { Module } from "./swallowed-loops-unit.ts";
import type { SourceFile } from "./trace-payloads.ts";

/** A swallow inside a repetition: where it is, what it is, and whether an opt-out line gives no reason. */
export interface Site {
  readonly file: string;
  readonly line: number;
  readonly swallow: string;
  readonly emptyReason: boolean;
}

export const OPT_OUT_PREFIX = "// Swallowed on purpose:";

/** iii-effect's wrappers that say a failure once per change: `sayingChanges` keeps it, `saidOnce` turns it into none. */
const SAYING = ["sayingChanges", "saidOnce"] as const;

/** Whether a node says a failure: a tap, or a call of one of iii-effect's saying wrappers. */
const saysAt = (at: NodePath): boolean =>
  saysStep(at.node) ||
  SAYING.some((name) => callsImported(at, name, fromIiiEffect));

const fromAdapters = (source: string) =>
  /^iii-effect-adapters(?:\/|$)/u.test(source) || source.startsWith(".");

/** The reason an opt-out line above a line gives: none without one, "" when it gives none. */
const optOut = (module: Module, line: number): string | undefined => {
  let reason: string | undefined;
  for (let at = line - 2; at >= 0; at -= 1) {
    const text = module.lines[at]?.trim() ?? "";
    if (!text.startsWith("//")) {
      break;
    }
    if (text.startsWith(OPT_OUT_PREFIX)) {
      reason = text.slice(OPT_OUT_PREFIX.length).trim();
      break;
    }
  }
  return reason;
};

/** The `poll` an options object of `changes({ … })` gives. */
const pollOf = (options: NodePath | undefined): NodePath[] =>
  options?.node.type === "ObjectExpression"
    ? children(options, "properties").flatMap((property) => {
        const { node } = property;
        if (
          node.type === "ObjectProperty" &&
          node.key.type === "Identifier" &&
          node.key.name === "poll"
        ) {
          const value = child(property, "value");
          return value === undefined ? [] : [value];
        }
        return node.type === "ObjectMethod" &&
          node.key.type === "Identifier" &&
          node.key.name === "poll"
          ? [property]
          : [];
      })
    : [];

/** The swallows of a unit's calls that run inside its repetitions. */
class SwallowScan extends Unit {
  /** Whether a stream is made from `reconnects` or `Stream.tick`. */
  private ticks(roots: readonly NodePath[]): boolean {
    return this.walk(roots, (at) => {
      const { node } = at;
      if (node.type === "Identifier" && at.isReferencedIdentifier()) {
        const source = importSource(at.scope.getBinding(node.name));
        return (
          (node.name === "reconnects" || node.name === "reconnectsOf") &&
          source !== undefined &&
          fromIiiEffect(source)
        );
      }
      return calleeOf(node) === "Stream.tick";
    });
  }

  /** What runs on every turn of a repetition found at one node. */
  private repeatedAt(at: NodePath): NodePath[] {
    const { node } = at;
    if (isEndless(node) && inEffectGen(at)) {
      const body = child(at, "body");
      return body === undefined ? [] : [body];
    }
    if (node.type !== "CallExpression") {
      return [];
    }
    const pipe = pipeOf(at);
    if (pipe !== undefined) {
      const turn = pipe.steps.findIndex((step) => repeatsStep(step.node));
      const ran =
        turn === -1 ? [] : [pipe.subject, ...pipe.steps.slice(0, turn)];
      const forEach = pipe.steps.findIndex(
        (step) => calleeOf(step.node) === "Stream.runForEach"
      );
      const each = forEach === -1 ? undefined : pipe.steps[forEach];
      const body =
        each === undefined ? undefined : children(each, "arguments")[0];
      const stream = [pipe.subject, ...pipe.steps.slice(0, forEach)];
      return body !== undefined && this.ticks(stream) ? [...ran, body] : ran;
    }
    const repeated = repeatedSubject(at);
    if (repeated !== undefined) {
      return [repeated];
    }
    const args = children(at, "arguments");
    if (calleeOf(node) === "Stream.runForEach" && args.length === 2) {
      const [stream, body] = args;
      return stream !== undefined && body !== undefined && this.ticks([stream])
        ? [body]
        : [];
    }
    if (callsImported(at, "schedule", fromAdapters) && args.length >= 2) {
      return args.slice(-1);
    }
    if (callsImported(at, "changes", fromAdapters)) {
      return pollOf(args[0]);
    }
    return [];
  }

  /** Every place in the unit that runs on every turn of something that repeats. */
  repeated(): NodePath[] {
    const found: NodePath[] = [];
    for (const module of this.modules.values()) {
      module.program.traverse({
        enter: (at) => {
          found.push(...this.repeatedAt(at));
        },
      });
    }
    return found;
  }

  /** The pipes that repeat what comes before a step of theirs, with how many steps come before it. */
  private repeatingPipes(): { at: NodePath; before: number }[] {
    const found: { at: NodePath; before: number }[] = [];
    for (const module of this.modules.values()) {
      module.program.traverse({
        CallExpression: (at) => {
          const before =
            pipeOf(at)?.steps.findIndex((step) => repeatsStep(step.node)) ?? -1;
          if (before !== -1) {
            found.push({ at, before });
          }
        },
      });
    }
    return found;
  }

  /**
   * Whether a pipe step says a failure: a tap, iii-effect's `sayingChanges(…)` or `saidOnce(…)`, or a
   * helper of the unit's that does (`saying("…")`).
   */
  private says(step: NodePath): boolean {
    if (saysAt(step)) {
      return true;
    }
    const target =
      step.node.type === "CallExpression" ? child(step, "callee") : step;
    const defined =
      target?.node.type === "Identifier"
        ? this.definitionOf(target)
        : undefined;
    return defined !== undefined && this.walk([defined], saysAt);
  }

  /**
   * Whether what is swallowed said its failure already: a pipe of its own, or a name bound to one,
   * with a step that says it, or a wrapper that says it around it (`saidOnce("…")(call(…))`).
   */
  private subjectSays(subject: NodePath, depth = 0): boolean {
    const bound =
      subject.node.type === "Identifier" ? this.definitionOf(subject) : subject;
    if (bound === undefined || depth > 8) {
      return false;
    }
    const wrapper =
      bound.node.type === "CallExpression" ? child(bound, "callee") : undefined;
    if (wrapper?.node.type === "CallExpression" && this.says(wrapper)) {
      return true;
    }
    const pipe = pipeOf(bound);
    return (
      pipe !== undefined &&
      (pipe.steps.some((step) => this.says(step)) ||
        this.subjectSays(pipe.subject, depth + 1))
    );
  }

  /** A swallow at a node, when it swallows a call and nothing said its failure first. */
  private swallowAt(
    at: NodePath,
    upTo = Number.POSITIVE_INFINITY
  ): { swallow: NodePath; name: string }[] {
    const pipe = pipeOf(at);
    if (pipe !== undefined) {
      return pipe.steps.slice(0, upTo).flatMap((step, index) => {
        const name = swallowStep(step);
        const before = pipe.steps.slice(0, index);
        return name === undefined ||
          before.some((each) => this.says(each)) ||
          this.subjectSays(pipe.subject) ||
          !this.reachesCall([pipe.subject, ...before])
          ? []
          : [{ name, swallow: step }];
      });
    }
    const called = swallowCall(at);
    return called !== undefined &&
      !this.subjectSays(called.subject) &&
      this.reachesCall([called.subject])
      ? [{ name: called.name, swallow: at }]
      : [];
  }

  /** Every swallow of a call that runs inside a repetition, unless a reason above it lets it be. */
  sites(): Site[] {
    const found = new Map<Node, Site>();
    const record = (swallows: { swallow: NodePath; name: string }[]) => {
      for (const { name, swallow } of swallows) {
        const module = this.moduleOf(swallow);
        const line = swallow.node.loc?.start.line ?? 0;
        const reason = module === undefined ? undefined : optOut(module, line);
        if (module !== undefined && reason !== "" && reason !== undefined) {
          continue;
        }
        found.set(swallow.node, {
          emptyReason: reason === "",
          file: module?.file ?? "",
          line,
          swallow: name,
        });
      }
    };
    // A swallow in the pipe that repeats, before the step that repeats it.
    for (const { at, before } of this.repeatingPipes()) {
      record(this.swallowAt(at, before));
    }
    this.walk(this.repeated(), (at) => {
      record(this.swallowAt(at));
      return false;
    });
    return [...found.values()].toSorted(
      (a, b) => a.file.localeCompare(b.file) || a.line - b.line
    );
  }
}

/** The swallows of calls inside repetitions in one worker's or package's source, and what did not parse. */
export interface Scan {
  readonly sites: readonly Site[];
  readonly unparsed: readonly string[];
}

export const swallowedSites = (files: readonly SourceFile[]): Scan => {
  const unit = new SwallowScan(files);
  return { sites: unit.sites(), unparsed: unit.unparsed };
};
