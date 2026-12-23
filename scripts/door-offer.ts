// What the mcp-apps door would offer of a worker, built from its real contracts as `serve`
// registers them: the same metadata, read by the door's own `offerOf`. Every call through the door
// is an agent's, so a `callers: "app"` or `returnsCredential` function, or one that runs only on a
// person's approval of each call (`onBehalf` `spends`, `sends`, `acts_physically`,
// `deletes_for_good`, `administers`),
// must never be among them.
import { Schema } from "effect";

import { registration } from "../packages/iii-effect/src/contract.ts";
import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import { viewReaderId } from "../packages/iii-effect/src/view-spec.ts";
import { viewMetadata } from "../packages/iii-effect/src/view.ts";
import type { ListedFunction } from "../workers/mcp-apps/src/engine.ts";
import { offerOf, RECEIPT_MARKS } from "../workers/mcp-apps/src/offer.ts";
import type { Offer } from "../workers/mcp-apps/src/offer.ts";

const decodeMetadata = Schema.decodeUnknownSync(
  Schema.NullOr(Schema.Record(Schema.String, Schema.Json))
);

/** The worker's functions as the engine would list them to the door. */
export const listedOf = (
  worker: string,
  specs: readonly AnySpec[]
): ListedFunction[] => {
  const listed = specs.map((spec): ListedFunction => {
    const form = registration(spec, viewMetadata(spec, worker));
    return {
      description: spec.description,
      function_id: spec.id,
      metadata: decodeMetadata(form.metadata ?? null),
      private: spec.private,
    };
  });
  return specs.some((spec) => spec.view !== undefined)
    ? [
        ...listed,
        { function_id: viewReaderId(worker), metadata: { internal: true } },
      ]
    : listed;
};

const FIX =
  "Fix: keep the mark in the function's metadata (iii-effect's viewMetadata) and offerOf leaving it out (workers/mcp-apps/src/offer.ts); a function a view calls says callers: \"any\", returns no credential and needs no person's approval of each call";

/** The worker's functions the door would offer that it must never offer. */
export const doorOfferProblems = (
  worker: string,
  specs: readonly AnySpec[],
  offer: (app: string, functions: readonly ListedFunction[]) => Offer = offerOf
): string[] => {
  const byId = new Map(specs.map((spec) => [spec.id, spec] as const));
  return [...offer(worker, listedOf(worker, specs)).tools.values()].flatMap(
    (tool) => {
      const spec = byId.get(tool.id);
      const marks = [
        ...(spec?.callers === "app"
          ? ['callers: "app" (only the worker and its console page call it)']
          : []),
        ...(spec?.returnsCredential === undefined
          ? []
          : ["returnsCredential (its answer carries a credential)"]),
        ...(spec?.onBehalf !== undefined && RECEIPT_MARKS.has(spec.onBehalf)
          ? [
              `onBehalf: "${spec.onBehalf}" (it runs only on a person's approval of each call)`,
            ]
          : []),
      ];
      return marks.length === 0
        ? []
        : [
            `${tool.id} is ${marks.join(" and ")}, yet the mcp-apps door would offer it to MCP hosts, where every call is an agent's. ${FIX}`,
          ];
    }
  );
};
