// The fakes a stand-in answers from, loaded from modules: each default-exports a `Fake`, or a list
// of them, one per service, as a worker of several services does. A module that exports neither,
// or an empty list, is refused by its path.
import { pathToFileURL } from "node:url";

import { Predicate } from "effect";

import type { Fake } from "./fake.ts";

const isFake = (value: unknown): value is Fake =>
  Predicate.hasProperty(value, "service") &&
  typeof value.service === "string" &&
  Predicate.hasProperty(value, "answer") &&
  typeof value.answer === "function";

/** Every fake of the modules at these paths (or URLs), in order; throws for one that holds none. */
export const loadFakes = async (
  paths: readonly (string | URL)[]
): Promise<Fake[]> => {
  const loaded = await Promise.all(
    paths.map(async (path) => {
      const where = path instanceof URL ? path : pathToFileURL(path);
      const module: unknown = await import(where.href);
      const exported = Predicate.hasProperty(module, "default")
        ? module.default
        : undefined;
      const each: unknown[] = Array.isArray(exported) ? exported : [exported];
      if (each.length === 0 || !each.every(isFake)) {
        throw new Error(
          `${String(path)} does not default-export a Fake or a list of them`
        );
      }
      return each.filter(isFake);
    })
  );
  return loaded.flat();
};
