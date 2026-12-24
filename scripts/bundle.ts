// What every bundle built here with Rolldown shares.
import type { InputOptions, OutputOptions } from "rolldown";

/**
 * An import nothing answers fails the build. Rolldown only warns about one and leaves it in the
 * bundle, to fail where the bundle runs. One inside a `try` (an optional package) is not reported.
 */
export const refuseUnresolved: NonNullable<InputOptions["onLog"]> = (
  level,
  log,
  handle
) => {
  handle(log.code === "UNRESOLVED_IMPORT" ? "error" : level, log);
};

/** `names` and every subpath of each: Rolldown takes a string in `external` as that id alone. */
export const packages = (...names: readonly string[]): RegExp =>
  new RegExp(
    `^(?:${names.map((name) => name.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)).join("|")})(?:/|$)`,
    "u"
  );

/** Comments marked as legal (`/*!`, `@license`, `@preserve`) stay in a bundle; the others go. */
export const licencesOnly = {
  annotation: false,
  jsdoc: false,
  legal: true,
} satisfies OutputOptions["comments"];
