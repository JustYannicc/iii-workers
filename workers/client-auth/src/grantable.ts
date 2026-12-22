// What a client may ever be given. Two parts: the deployment's list of grantable functions, a file
// the machine provides (never a setting, which any caller of configuration::set could widen), and
// a floor in code that no file and no record can lift.
import defaultDeny from "agent-guard/default-deny.json" with { type: "json" };
import { matchesGlob } from "agent-guard/globs";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { Applies } from "./contracts.ts";
import type { LimitKind } from "./contracts.ts";

/**
 * What no agent may call by default, no client may be given either: `pnpm check:worker` keeps every
 * function that hands out a credential or administers something on agent-guard's list. A lender's
 * `secrets::lend::*` is the one part of `secrets::` a deployment may list, so NEVER says that one.
 */
const AGENTS_NEVER = defaultDeny
  .map((entry) => entry.glob)
  .filter((glob) => glob !== "secrets::*");

/**
 * Never a client's, said here whatever becomes of the agents' list: the engine and its plumbing,
 * settings, state and streams, a shell, the credential stores, approvals and the door itself.
 */
const NEVER = [
  /^engine::/u,
  /^compose::/u,
  /^configuration::/u,
  /^state::/u,
  /^stream::/u,
  /^shell::/u,
  /^harness::/u,
  /^iii::/u,
  /^rbac-proxy::/u,
  /^client-auth::/u,
  /^connect::/u,
  /^onepassword::/u,
  /^agent-guard::/u,
  /^approval::/u,
  /^approval-gate::/u,
  /^secrets::(?!lend::)/u,
  /::on-config-change$/u,
  /::failure-detail$/u,
];

/** Every client may read its own grant. */
export const ALWAYS = ["client-auth::self"] as const;

export const neverGrantable = (id: string) =>
  NEVER.some((pattern) => pattern.test(id)) ||
  AGENTS_NEVER.some((glob) => matchesGlob(glob, id, "default"));

/**
 * What rbac-proxy lets every session call unless it is told not to, but for
 * `engine::workers::register`, which a connection needs. A client's log line would stand in the
 * engine's logs beside the workers' own, and nothing a client is given takes a channel or baggage.
 */
export const FORBIDDEN = [
  "engine::baggage::get",
  "engine::baggage::get_all",
  "engine::baggage::set",
  "engine::channels::create",
  "engine::log::debug",
  "engine::log::error",
  "engine::log::info",
  "engine::log::trace",
  "engine::log::warn",
] as const;

/** What each function a client may be given does with a client's limits. */
export type Grantable = ReadonlyMap<string, LimitKind | "none">;

const Entries = Schema.fromJsonString(
  Schema.Array(
    Schema.Union([
      Schema.String,
      Schema.Struct({ id: Schema.String, limits: Applies }),
    ])
  )
);

/**
 * What may be granted, from the file's text: a JSON array of exact function ids, one that enforces
 * a client's limits as `{ id, limits }`. Anything else is refused whole, so a bad file grants
 * nothing: an id the floor holds back, or one named twice, whose two entries could disagree.
 */
export const parseGrantable = (text: string): Grantable => {
  // Its own failure is dropped: it quotes the text, which may be another file named by mistake.
  const parsed = Schema.decodeUnknownOption(Entries, {
    onExcessProperty: "error",
  })(text);
  if (Option.isNone(parsed)) {
    throw new Error("the grantable list is not a JSON array of function ids");
  }
  const entries = parsed.value.map((entry) =>
    Predicate.isString(entry)
      ? ([entry, "none"] as const)
      : ([entry.id, entry.limits] as const)
  );
  const held = entries.filter(([id]) => neverGrantable(id));
  if (held.length > 0) {
    throw new Error(
      `the grantable list names ${held.length} function(s) no client may be given`
    );
  }
  const grantable = new Map(entries);
  if (grantable.size !== entries.length) {
    throw new Error("the grantable list names a function twice");
  }
  return grantable;
};

/** The grantable list could not be used; why, in words that name no value from the file. */
export class GrantableUnusable extends Schema.TaggedError<GrantableUnusable>()(
  "GrantableUnusable",
  { reason: Schema.String }
) {}
