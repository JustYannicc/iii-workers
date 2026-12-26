// An automation's picture, drawn from its definition and nothing else: what starts it, each step,
// and the way it goes from one to the next.
import type { Diagram, DiagramEdge, DiagramNode } from "../shapes.ts";
import { whenOf } from "../when.ts";
import { eventTitle } from "../words.ts";
import { cronOf } from "./cron.ts";
import type { Definition, Step } from "./definition.ts";
import { functionOf } from "./next.ts";

const TRIGGER = "(trigger)";
const END = "(end)";

/** A loose end: a node the next step follows, and what the line to it says. */
interface Open {
  readonly from: string;
  readonly label?: string;
}

const appOf = (functionId: string) => functionId.split("::")[0] ?? functionId;

const triggerNode = (trigger: Definition["trigger"]): DiagramNode => {
  if (trigger.kind === "event") {
    return {
      app: appOf(trigger.event),
      detail: trigger.event,
      id: TRIGGER,
      kind: "trigger",
      title: eventTitle(trigger.event),
    };
  }
  if (trigger.kind === "schedule") {
    const cron = cronOf(trigger);
    return {
      detail:
        cron === undefined
          ? `${trigger.at} (${trigger.timezone})`
          : whenOf(cron),
      id: TRIGGER,
      kind: "trigger",
      title: "At set times",
    };
  }
  return { id: TRIGGER, kind: "trigger", title: "When somebody starts it" };
};

const nodeOf = (step: Step): DiagramNode => {
  if (step.kind === "if") {
    return { id: step.id, kind: "choice", title: step.title };
  }
  if (step.kind === "call") {
    return {
      app: appOf(step.function),
      detail: functionOf(step),
      id: step.id,
      kind: "call",
      title: step.title,
    };
  }
  const details = {
    ask: "Asks you and waits",
    chat: "Starts a chat with an agent",
    collect: "Writes a list as one text",
    each: "Once for each item",
    stop: "Ends here",
    think: "Asks a model",
  };
  return {
    detail: details[step.kind],
    id: step.id,
    kind: "step",
    title: step.title,
  };
};

export const diagramOf = (definition: Definition): Diagram => {
  const nodes: DiagramNode[] = [triggerNode(definition.trigger)];
  const edges: DiagramEdge[] = [];
  const join = (opens: readonly Open[], to: string) => {
    edges.push(...opens.map((open) => ({ ...open, to })));
  };
  const draw = (
    steps: readonly Step[],
    opens: readonly Open[]
  ): readonly Open[] => {
    let current = opens;
    for (const step of steps) {
      nodes.push(nodeOf(step));
      join(current, step.id);
      if (step.kind === "stop") {
        join([{ from: step.id }], END);
        return [];
      }
      if (step.kind === "if") {
        current = [
          ...draw(step.yes, [{ from: step.id, label: "yes" }]),
          ...draw(step.no ?? [], [{ from: step.id, label: "no" }]),
        ];
      } else if (step.kind === "each") {
        const last = draw(step.steps, [{ from: step.id, label: "each item" }]);
        join(
          last.map((open) => ({ ...open, label: open.label ?? "next item" })),
          step.id
        );
        current = [{ from: step.id, label: "all done" }];
      } else {
        current = [{ from: step.id }];
      }
    }
    return current;
  };
  join(draw(definition.steps, [{ from: TRIGGER }]), END);
  nodes.push({ id: END, kind: "end", title: "Done" });
  return { edges, nodes };
};
