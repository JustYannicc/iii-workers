// The handlers packages/atlassian writes out for a worker's generated functions, held to the rules
// `pnpm check:worker` holds every worker to: each approval in them is one the check reads, and one
// taken out is one it misses. Over every write of Atlassian's Jira Software document.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { test } from "vitest";

import {
  exportName,
  handlersFile,
} from "../packages/atlassian/src/handlers.ts";
import { markedFunctions } from "../packages/atlassian/src/marked.ts";
import { asking, writesOf } from "../packages/atlassian/src/marks.ts";
import type { Mark } from "../packages/atlassian/src/marks.ts";
import { tables } from "../packages/atlassian/src/tables.ts";
import { onBehalfProblems } from "./on-behalf.ts";
import { actsFor } from "./worker-contracts.ts";

class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {}) {}

const documents = [tables.jiraSoftware];
const at = () => Effect.succeed({ root: "", send: () => Effect.succeed(null) });
type At = Effect.Success<ReturnType<typeof at>>;

const REFUSES = {
  mark: "administers",
  refuses: "many projects share it",
  route: "An admin.",
  why: "Many projects share it.",
} as const;
const asks = asking<At, NotOffered, never>({
  people: () => Effect.succeed([]),
});

/** Every third write refuses, the others ask: what matters here is only that both are there. */
const marks = Object.fromEntries(
  writesOf(documents).map(
    ({ key, operation }, index): [string, Mark<At, NotOffered, never>] => [
      key,
      index % 3 === 0 && key !== "agile::create-sprint"
        ? REFUSES
        : {
            asks: asks({
              said: Object.keys(operation.input.properties ?? {}),
              says: () => "Change it",
            }),
            mark: "sends",
            why: "Others are told.",
          },
    ]
  )
);
const { contracts } = markedFunctions({
  at,
  failure: NotOffered,
  marks,
  refuse: () => new NotOffered(),
  tables: documents,
});
const acts = contracts.map((spec) =>
  actsFor({
    exported: exportName(spec.id.split("::").slice(1).join("::")),
    spec,
  })
);

test("check:worker finds every approval and refusal in the handlers as written", async () => {
  const text = await handlersFile(documents, marks);
  assert.deepEqual(onBehalfProblems(acts, text), []);
  assert.equal(
    text.match(/\bimplement\(/gu)?.length,
    writesOf(documents).length
  );
});

test("a handler that skips the approval, or is gone, is one it names", async () => {
  const text = await handlersFile(documents, marks);
  const skips = text.replace(
    /requirePersonApproval\(\s*contracts\.agileCreateSprint\s*\)/u,
    "Effect.void"
  );
  assert.notEqual(skips, text);
  assert.match(
    onBehalfProblems(acts, skips).join("\n"),
    /^jira::agile::create-sprint .*does not ask/u
  );
  assert.match(
    onBehalfProblems(acts, text.replaceAll("agileCreateSprint", "other")).join(
      "\n"
    ),
    /^jira::agile::create-sprint .*no handler/u
  );
});
