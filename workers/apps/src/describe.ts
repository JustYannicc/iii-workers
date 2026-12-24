// The engine's lists turned into apps, in words. Everything said about an app is something
// registered; nothing is guessed.
import { Option, Schema } from "effect";
import type { FlowPicture, FlowStage } from "iii-effect-flow/picture";

import type { ListedFunction, ListedWorker } from "./engine.ts";
import { functionOf, observersOf, ownerOf, refTo, titleOf } from "./lookup.ts";
import type { Index } from "./lookup.ts";
import { BEHIND_A_PART, PARTS } from "./parts.ts";
import { ActsSchema } from "./shapes.ts";
import type {
  Announced,
  App,
  AppSummary,
  Automation,
  Stage,
  Starts,
  Tool,
} from "./shapes.ts";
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

/** The names of the apps other than this one that react to `fn`. */
const reactingTo = (index: Index, app: string, fn: ListedFunction) => {
  const names = new Set(
    observersOf(index, fn).map(({ target }) => ownerOf(index, target).name)
  );
  names.delete(app);
  return names;
};

/** An app's events, and any other function of it another app has chosen to react to. */
const announcedBy = (index: Index, app: string) =>
  (index.served.get(app) ?? []).flatMap((fn) => {
    const reacting = reactingTo(index, app, fn);
    const isEvent = fn.private === true && !isInternal(fn);
    return (isEvent || reacting.size > 0) && !GENERATED.test(fn.function_id)
      ? [{ fn, reacting }]
      : [];
  });

/** The functions an app can be asked for, but those a schedule, a web address or a queue runs. */
const offeredBy = (index: Index, app: string, starts: Starts) => {
  const started = new Set([
    ...netsOf(index, app),
    ...[...starts.schedules, ...starts.web_addresses, ...starts.queues].map(
      ({ function_id }) => function_id
    ),
  ]);
  return (index.served.get(app) ?? []).filter((fn) => {
    // `callers: "app"`: only its own page calls it.
    const isHidden =
      fn.private === true || isInternal(fn) || fn.metadata?.callers === "app";
    return !(
      isHidden ||
      started.has(fn.function_id) ||
      GENERATED.test(fn.function_id)
    );
  });
};

const eventOf = ({
  fn,
  reacting,
}: ReturnType<typeof announcedBy>[number]): Announced => ({
  description: describedAs(fn),
  function_id: fn.function_id,
  reacting: [...reacting].toSorted().map(refTo),
  title: titleOf(fn, fn.function_id, eventTitle),
});

const toolOf = (
  fn: ListedFunction,
  titles: ReadonlyMap<string, string>
): Tool => {
  const { function_id, metadata } = fn;
  const tool: Tool = {
    description: describedAs(fn),
    function_id,
    only_reads: metadata?.read_only === true,
    title: titles.get(function_id) ?? titleOf(fn, function_id),
  };
  const acts = actsOf(metadata?.on_behalf);
  return Option.isSome(acts) ? { ...tool, acts: acts.value } : tool;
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

/** Who an app is: what the list and its own view both say first. */
const identityOf = (index: Index, app: string, worker: ListedWorker) => {
  const identity = {
    app,
    description: sentenceOf(index, worker),
    kind: index.flows.has(app) ? ("automation" as const) : ("app" as const),
    part_of_iii: isPartOfIii(worker),
    title: refTo(app).title,
  };
  const since = worker.connected_at_ms ?? undefined;
  return since === undefined
    ? identity
    : { ...identity, connected_since: since };
};

/** Every app as the list shows it: counted, and not put in words, so a long list stays quick. */
export const summarise = (index: Index): readonly AppSummary[] =>
  [...index.workers].map(([app, worker]) => {
    const starts = startsOf(index, app);
    return {
      ...identityOf(index, app, worker),
      counts: {
        events: announcedBy(index, app).length,
        reactions: starts.events.length,
        schedules: starts.schedules.length,
        tools: offeredBy(index, app, starts).length,
        web_addresses: starts.web_addresses.length,
      },
    };
  });

/** An app but for its diagrams and instructions, which only `apps::get` adds. */
export type Described = Omit<App, "diagrams" | "instructions">;

/** What the engine knows of the app called `app`, or nothing when it is not on the engine. */
export const describe = (index: Index, app: string): Described | undefined => {
  const worker = index.workers.get(app);
  if (worker === undefined) {
    return undefined;
  }
  const starts = startsOf(index, app);
  const flows = index.flows.get(app) ?? [];
  const titles = flowTitles(flows);
  const described: Described = {
    ...identityOf(index, app, worker),
    automations: flows.map((flow) =>
      automationOf(index, worker.namespace, flow)
    ),
    events: announcedBy(index, app).map(eventOf),
    starts,
    tools: offeredBy(index, app, starts).map((fn) => toolOf(fn, titles)),
  };
  const settings = index.settings.get(app);
  return settings === undefined
    ? described
    : { ...described, settings_id: settings };
};
