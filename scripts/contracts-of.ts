// The function contracts a worker exports from src/contracts.ts: what pack-worker checks the docs
// against, and what publish-worker waits for the engine to list before the registry reads it.
import path from "node:path";
import { pathToFileURL } from "node:url";

/** A contract as the scripts see it: its id, and the view it names when it has one. */
export interface Contract {
  readonly id: string;
  readonly view: string | undefined;
}

const viewOf = (value: object): string | undefined =>
  "view" in value &&
  typeof value.view === "object" &&
  value.view !== null &&
  "name" in value.view &&
  typeof value.view.name === "string"
    ? value.view.name
    : undefined;

/** Every contract `workers/<folder>/src/contracts.ts` exports, under any name. */
export const contractsOf = async (dir: string): Promise<Contract[]> => {
  const module: unknown = await import(
    pathToFileURL(path.join(dir, "src/contracts.ts")).href
  );
  return Object.values(
    typeof module === "object" && module !== null ? module : {}
  ).flatMap((value: unknown) =>
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "input" in value &&
    "output" in value
      ? [{ id: value.id, view: viewOf(value) }]
      : []
  );
};
