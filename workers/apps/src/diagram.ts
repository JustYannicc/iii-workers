// Diagrams as data, built from what an app is registered with and nothing else.
import type {
  App,
  Automation,
  Diagram,
  DiagramEdge,
  DiagramNode,
  Stage,
  Starts,
  TitledDiagram,
} from "./shapes.ts";
import { firstSentence } from "./words.ts";

/** How many nodes of one kind a diagram holds before the rest become one "and N more". */
const MANY = 6;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** The first nodes of a kind, the rest as one node that says how many. */
const few = (
  nodes: readonly DiagramNode[],
  more: (count: number) => DiagramNode
): readonly DiagramNode[] =>
  nodes.length <= MANY
    ? nodes
    : [...nodes.slice(0, MANY - 1), more(nodes.length - MANY + 1)];

/** What starts something: a node per schedule, web address, event and queue. */
const triggersOf = (starts: Starts): readonly DiagramNode[] => [
  ...few(
    starts.schedules.map(({ function_id, name, paused, what, when }, at) => ({
      detail: paused === true ? "Paused" : (name ?? what),
      id: `schedule:${at}:${function_id}`,
      kind: "trigger" as const,
      title: when,
    })),
    (count) => ({
      id: "schedules",
      kind: "trigger",
      title: plural(count, "more schedule"),
    })
  ),
  ...few(
    starts.web_addresses.map(({ method, path, what }) => ({
      detail: what,
      id: `web:${method} ${path}`,
      kind: "trigger" as const,
      title: `${method} ${path}`,
    })),
    (count) => ({
      id: "web",
      kind: "trigger",
      title: plural(count, "more web address", "more web addresses"),
    })
  ),
  ...few(
    starts.events.map(({ event, from, function_id, title }) => ({
      app: from.app,
      detail: from.title,
      id: `event:${event}:${function_id}`,
      kind: "trigger" as const,
      title,
    })),
    (count) => ({
      id: "events",
      kind: "trigger",
      title: plural(count, "more event"),
    })
  ),
  ...few(
    starts.queues.map(({ topic, what }, at) => ({
      detail: what,
      id: `queue:${at}:${topic}`,
      kind: "trigger" as const,
      title: `Work waiting in ${topic}`,
    })),
    (count) => ({
      id: "queues",
      kind: "trigger",
      title: plural(count, "more queue"),
    })
  ),
];

/** An app as a whole: what starts it, the app, and who reacts to what it announces. */
export const appDiagram = (
  app: Pick<App, "app" | "description" | "events" | "starts" | "title">
): Diagram => {
  const centre: DiagramNode = {
    app: app.app,
    detail: firstSentence(app.description),
    id: "app",
    kind: "app",
    title: app.title,
  };
  const triggers = triggersOf(app.starts);
  // One node per app that reacts, however many of the events it reacts to.
  const because = new Map<string, { title: string; events: string[] }>();
  for (const { reacting, title } of app.events) {
    for (const each of reacting) {
      const known = because.get(each.app) ?? { events: [], title: each.title };
      known.events.push(title);
      because.set(each.app, known);
    }
  }
  const reacts = few(
    [...because].map(([name, { events, title }]) => ({
      app: name,
      detail:
        events.length === 1
          ? `On: ${events[0]}`
          : `On ${plural(events.length, "event")}`,
      id: `reacts:${name}`,
      kind: "reacts" as const,
      title,
    })),
    (count) => ({
      id: "reacts",
      kind: "reacts",
      title: plural(count, "more app"),
    })
  );
  return {
    edges: [
      ...triggers.map(({ id }) => ({ from: id, to: centre.id })),
      ...reacts.map(({ id }) => ({ from: centre.id, to: id })),
    ],
    nodes: [...triggers, centre, ...reacts],
  };
};

const SAYS: Readonly<Record<Stage["kind"], string | undefined>> = {
  ask: "Asks you, and waits for the answer",
  end: undefined,
  wait: "Waits until its time",
  work: undefined,
};

/** A step that may go more than one way, a failure aside, is a choice; so is a question. */
const kindOf = (stage: Stage): DiagramNode["kind"] => {
  if (stage.kind === "end") {
    return "end";
  }
  const ways = stage.moves.filter(({ when }) => when !== "if it fails");
  return stage.kind === "ask" || (stage.kind === "work" && ways.length > 1)
    ? "choice"
    : "step";
};

/** An automation: what starts it, its steps with what each calls, and where each may go next. */
export const automationDiagram = (
  automation: Pick<Automation, "stages" | "start">,
  starts?: Starts
): Diagram => {
  const triggers = starts === undefined ? [] : triggersOf(starts);
  const nodes: DiagramNode[] = [...triggers];
  const edges: DiagramEdge[] = triggers.map(({ id }) => ({
    from: id,
    to: `step:${automation.start}`,
  }));
  for (const stage of automation.stages) {
    const id = `step:${stage.name}`;
    const detail = SAYS[stage.kind];
    const step: DiagramNode = { id, kind: kindOf(stage), title: stage.title };
    nodes.push(detail === undefined ? step : { ...step, detail });
    for (const { to, when } of stage.moves) {
      const move: DiagramEdge = { from: id, to: `step:${to}` };
      edges.push(when === undefined ? move : { ...move, label: when });
    }
    for (const { from, function_id, title } of stage.calls) {
      const called = `call:${stage.name}:${function_id}`;
      nodes.push({
        app: from.app,
        detail: from.title,
        id: called,
        kind: "call",
        title,
      });
      edges.push({ from: id, label: "uses", to: called });
    }
  }
  return { edges, nodes };
};

/** What starts one automation of an app that has several: only what runs a function of its own. */
const startsOf = (starts: Starts, id: string): Starts => {
  const own = ({ function_id }: { readonly function_id: string }) =>
    function_id.startsWith(`${id}::`);
  return {
    events: starts.events.filter(own),
    queues: starts.queues.filter(own),
    schedules: starts.schedules.filter(own),
    web_addresses: starts.web_addresses.filter(own),
  };
};

/** Every diagram of an app: each automation it has, then the app among the others. */
export const diagramsOf = (
  app: Omit<App, "diagrams">
): readonly TitledDiagram[] => {
  const [only, ...others] = app.automations;
  const automations = app.automations.map((automation) => ({
    diagram: automationDiagram(
      automation,
      only !== undefined && others.length === 0
        ? app.starts
        : startsOf(app.starts, automation.id)
    ),
    title: automation.description,
  }));
  const whole = appDiagram(app);
  // An app nothing starts and nobody reacts to would be one box on its own.
  return whole.nodes.length > 1
    ? [...automations, { diagram: whole, title: "How it connects" }]
    : automations;
};
