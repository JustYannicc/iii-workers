// Which version of its program a worker's build is, and whether a newer one is out
// (`connect/browser-program`). Connect owns the contract. The worker that hands iii's browser its
// program (auth.checked_by.browser, `provider`) serves `programVersion(<its name>)`. The name is made
// from the provider's alone, so a description names a worker and never a function of its choosing. A provider without it has
// a row that says nothing of versions.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

/** A version as it stands on the row: numbers and dots alone, so that it can say nothing else. */
const Version = Schema.String.check(
  Schema.isPattern(/^\d{1,9}(?:\.\d{1,9}){0,5}$/u)
);

const Since = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u)
).annotate({
  description:
    "When this worker first saw a version newer than this build, as an ISO 8601 instant in UTC: this one, or one before it that the build misses too.",
});

/** `<worker>::browser::version`: which version a build is, and the newer one that is out. */
export const programVersion = (worker: string) =>
  defineFunction({
    description:
      "Which version one of this worker's builds is, and the newer one that is out, if any: for the Connections page's row, asked with the build iii's browser last started. Answers from what the worker noted before, and asks nobody.",
    id: `${worker}::browser::version`,
    input: Schema.Struct({
      build: Schema.String.annotate({
        description:
          "The build's id, as the worker's browser::launch named it.",
      }),
    }),
    internal: true,
    output: Schema.Struct({
      newer: Schema.optionalKey(
        Schema.Struct({ since: Since, version: Version }).annotate({
          description:
            "The newest version the browser would be given, when that is newer than this build.",
        })
      ),
      version: Schema.optionalKey(
        Version.annotate({
          description:
            "The build's version. Left out for one it does not know.",
        })
      ),
    }),
    readOnly: true,
  });
