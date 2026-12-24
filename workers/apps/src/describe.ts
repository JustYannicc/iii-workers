// The engine's lists turned into apps, in words. Everything said about an app is something
// registered; nothing is guessed.
import { Option, Schema } from "effect";
import type { FlowPicture, FlowStage } from "iii-effect-flow/picture";

import type { ListedFunction, ListedWorker } from "./engine.ts";
import { functionOf, observersOf, ownerOf, refTo, titleOf } from "./lookup.ts";
import type { Index } from "./lookup.ts";
import { BEHIND_A_PART, PARTS } from "./parts.ts";
import { ActsSchema } from "./shapes.ts";
import type { Announced, App, Automation, Stage, Tool } from "./shapes.ts";
import { describedAs, netsOf, startsOf } from "./starts.ts";
import { eventTitle, firstSentence, sentenceCase } from "./words.ts";

/** Handlers iii-effect and iii's console put on a worker for themselves. */
const GENERATED =
  /::(?:ui-content|settings-content|ui-read|connections|failure-detail|on[-_]config[-_]change|workflow::sweep)$/u;

const actsOf = Schema.decodeUnknownOption(ActsSchema);

const isInternal = (fn: ListedFunction) => fn.metadata?.internal === true;

/** What a flow's own two functions are to a person; their ids say only `get` and `list`. */
const flowTitles = (flows: readonly FlowPicture[]) =>
  new Map(
    flows.flatMap(({ id }): readonly (readonly [string, string])[] => [
      [`${id}::get`, "See one item and how far it got"],
      [`${id}::list`, "See everything it is working on"],
    ])
  );

/** The apps other than this one that react to `fn`. */
const reactingTo = (index: Index, app: string, fn: ListedFunction) => {
  const names = new Set(
    observersOf(index, fn).map(({ target }) => ownerOf(index, target).name)
  );
  names.delete(app);
  return [...names].toSorted().map(refTo);
};

const eventsOf = (index: Index, app: string): readonly Announced[] =>
  (index.served.get(app) ?? []).flatMap((fn) => {
    const { function_id } = fn;
    const reacting = reactingTo(index, app, fn);
    const isEvent = fn.private === true && !isInternal(fn);
    // An event, or a function another app has chosen to react to.
    if (GENERATED.test(function_id) || !(isEvent || reacting.length > 0)) {
      return [];
    }
    return [
      {
        description: describedAs(fn),
        function_id,
        reacting,
        title: titleOf(fn, function_id, eventTitle),
      },
    ];
  });

const toolsOf = (
  index: Index,
  app: string,
  // What a schedule, a web address or a queue runs is said there.
  started: ReadonlySet<string>
): readonly Tool[] => {
  const titles = flowTitles(index.flows.get(app) ?? []);
  return (index.served.get(app) ?? []).flatMap((fn) => {
    const { function_id, metadata } = fn;
    // `callers: "app"`: only its own page calls it.
    const isHidden =
      fn.private === true || isInternal(fn) || metadata?.callers === "app";
    if (isHidden || GENERATED.test(function_id) || started.has(function_id)) {
      return [];
    }
    const tool: Tool = {
      description: describedAs(fn),
      function_id,
      only_reads: metadata?.read_only === true,
      title: titles.get(function_id) ?? titleOf(fn, function_id),
    };
    const acts = actsOf(metadata?.on_behalf);
    return [Option.isSome(acts) ? { ...tool, acts: acts.value } : tool];
  });
};

const movesOf = (stage: FlowStage): Stage["moves"] => {
  const ways = stage.next
    .filter((to) => to !== stage.on_fail)
    .map((to, position) =>
      stage.kind === "wait" && position === 0
        ? { to, when: "at its time" }
        : { to }
    );
  return stage.on_fail === undefined
    ? ways
    : [...ways, { to: stage.on_fail, when: "if it fails" }];
};

const automationOf = (
  index: Index,
  namespace: string | null | undefined,
  flow: FlowPicture
): Automation => ({
  description: flow.description,
  id: flow.id,
  stages: flow.stages.map((stage) => ({
    calls: stage.calls.map((function_id) => {
      const ref = { function_id, namespace };
      return {
        from: refTo(ownerOf(index, ref).name),
        function_id,
        title: titleOf(functionOf(index, ref), function_id),
      };
    }),
    kind: stage.kind,
    moves: movesOf(stage),
    name: stage.name,
    title: stage.label ?? sentenceCase(stage.name),
  })),
  start: flow.start,
});

/** What an app does: iii's own parts in our words, others in theirs, else as their skill says. */
const sentenceOf = (index: Index, worker: ListedWorker) => {
  const own = (worker.description ?? "").trim();
  const skill = index.snapshot.skills.get(worker.name) ?? "";
  return PARTS.get(worker.name) ?? (own === "" ? firstSentence(skill) : own);
};

const isPartOfIii = ({ name, runtime }: ListedWorker) =>
  runtime === "engine" || PARTS.has(name) || BEHIND_A_PART.test(name);

/** An app but for its diagrams and instructions, which only `apps::get` needs. */
export type Described = Omit<App, "diagrams" | "instructions">;

/** What the engine knows of the app called `app`, or nothing when it is not on the engine. */
export const describe = (index: Index, app: string): Described | undefined => {
  const worker = index.workers.get(app);
  if (worker === undefined) {
    return undefined;
  }
  const starts = startsOf(index, app);
  const started = new Set([
    ...netsOf(index, app),
    ...[...starts.schedules, ...starts.web_addresses, ...starts.queues].map(
      ({ function_id }) => function_id
    ),
  ]);
  const automations = (index.flows.get(app) ?? []).map((flow) =>
    automationOf(index, worker.namespace, flow)
  );
  const described: Described = {
    app,
    automations,
    description: sentenceOf(index, worker),
    events: eventsOf(index, app),
    kind: automations.length > 0 ? "automation" : "app",
    part_of_iii: isPartOfIii(worker),
    starts,
    title: refTo(app).title,
    tools: toolsOf(index, app, started),
  };
  const since = worker.connected_at_ms ?? undefined;
  const settings = index.settings.get(app);
  const dated =
    since === undefined ? described : { ...described, connected_since: since };
  return settings === undefined ? dated : { ...dated, settings_id: settings };
};

/** Every app on the engine. */
export const describeAll = (index: Index): readonly Described[] =>
  [...index.workers.keys()].flatMap((app) => describe(index, app) ?? []);
