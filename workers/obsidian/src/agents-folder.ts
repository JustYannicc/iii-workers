// The agents' folder: where agents make their own notes. What is in it was written by an agent and
// nobody has checked it, whatever its text says about itself, so every read says so by the note's
// place alone. Only a person takes a note out, in Obsidian or on the disk: that is how they say it
// is theirs now. The worker's own writes are the agents' door, a device's push and a change made in
// the folder are the person's, so the rules here hold for the first and never for the others.
import { Effect } from "effect";

import { AgentsFolder } from "./contract/failures.ts";
import { same } from "./links.ts";

export interface Agents {
  /** The folder's name as set; empty when agents have none and write anywhere. */
  readonly name: string;
}

/** Whether a note is in the agents' folder, however the disk or the caller spells it. */
export const isUnchecked = ({ name }: Agents, path: string) =>
  name !== "" && same(path).startsWith(`${same(name)}/`);

/** Fails unless an agent may make a new note at `path`: with a folder of their own, only in it. */
export const mayMake = (agents: Agents, path: string) =>
  agents.name === "" || isUnchecked(agents, path)
    ? Effect.void
    : Effect.fail(
        new AgentsFolder({ folder: agents.name, path, reason: "new" })
      );

/**
 * Fails when moving a note would take it over the folder's edge. Out of it, the note would count as
 * the person's without them having seen it; into it, a note of theirs would no longer count as one.
 */
export const mayMove = (agents: Agents, from: string, to: string) => {
  const before = isUnchecked(agents, from);
  if (before === isUnchecked(agents, to)) {
    return Effect.void;
  }
  return Effect.fail(
    new AgentsFolder({
      folder: agents.name,
      path: from,
      reason: before ? "out" : "in",
    })
  );
};

/** Where an agent's own note of that name goes. */
export const amongAgents = ({ name }: Agents, path: string) =>
  name === "" ? path : `${name}/${path}`;
