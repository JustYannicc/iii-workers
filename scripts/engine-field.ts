// The engine puts the calling connection's id into every payload that is an object, as
// `_caller_worker_id` (packages/iii-effect/src/test-caller-field.ts says where it does). A struct
// drops it. An input that keeps the fields it does not know, to refuse them by name, has to leave
// this one out, or it refuses every call. `pnpm check:worker` gives each such input a call it takes,
// made from its own JSON Schema, with and without the field.
//
// Where no call can be made that the input takes (a check of its own asks for more than the schema
// says), a refusal still fails when it names the field. What a check says before it looks at the
// fields hides that: such inputs are counted (`untried`), not failed.
//
// What it does not see: a handler that judges the raw payload itself (`CurrentInvocation`'s
// `payload`). Its tests do, since `testLayer` puts the field in as the engine does.
import { Option, Result, Schema } from "effect";
import type { SchemaAST } from "effect";

import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import {
  callsFor,
  CONNECTION,
  formatOf,
  jsonOf,
} from "../packages/iii-effect/src/example-calls.ts";

/** The field, by the engine's name for it. */
const FIELD = "_caller_worker_id";
/** What a call is read into first, as it arrives: the last step of the input's own codec. */
const arrivesAs = (ast: SchemaAST.AST): SchemaAST.AST => {
  const last = ast.encoding?.at(-1);
  return last === undefined ? ast : arrivesAs(last.to);
};

/** Whether an input drops a field it does not know at once, as a struct does. */
const dropsOthers = (ast: SchemaAST.AST) => {
  const first = arrivesAs(ast);
  return (
    first._tag === "Objects" &&
    first.indexSignatures.length === 0 &&
    first.annotations?.parseOptions === undefined
  );
};

/** What an input says against a call: nothing when it takes it, or when it could not be asked. */
const saidOf = (
  spec: AnySpec,
  given: Schema.JsonObject
): Option.Option<string> => {
  try {
    const read = Schema.decodeUnknownResult(spec.json.input)(given);
    return Option.some(Result.isFailure(read) ? String(read.failure) : "");
  } catch {
    return Option.none();
  }
};

/** A call as the engine hands it on. */
const stamped = (given: Schema.JsonObject): Schema.JsonObject =>
  Object.fromEntries([...Object.entries(given), [FIELD, CONNECTION]]);

type Taking =
  | { readonly _tag: "taken" }
  | { readonly _tag: "untried" }
  | { readonly _tag: "refused"; readonly why: string };
const TAKEN: Taking = { _tag: "taken" };

/** How an input takes the engine's field; `untried` when no call was found that it takes. */
export const takingOf = (spec: AnySpec): Taking => {
  if (dropsOthers(spec.json.input.ast)) {
    return TAKEN;
  }
  const calls = callsFor(formatOf(jsonOf(spec)));
  const taken = calls.find((given) => Option.contains(saidOf(spec, given), ""));
  const why = (taken === undefined ? calls : [taken])
    .flatMap((given) => Option.toArray(saidOf(spec, stamped(given))))
    .find((said) => (taken === undefined ? said.includes(FIELD) : said !== ""));
  if (why !== undefined) {
    return { _tag: "refused", why };
  }
  return taken === undefined ? { _tag: "untried" } : TAKEN;
};

/** What refuses the engine's field among a worker's functions, and how many could not be tried. */
export const engineFieldFindings = (specs: readonly AnySpec[]) => {
  const problems: string[] = [];
  let untried = 0;
  for (const spec of specs) {
    const taking = takingOf(spec);
    if (taking._tag === "untried") {
      untried += 1;
    }
    if (taking._tag === "refused") {
      problems.push(
        `${spec.id} refuses every call that comes through the engine, for the ${FIELD} the engine puts into its payload: ${taking.why.split("\n")[0] ?? ""}. Fix: leave out that one name, at the top of the call only, where the input looks for fields it does not take (name !== "${FIELD}")`
      );
    }
  }
  return { problems, untried };
};
