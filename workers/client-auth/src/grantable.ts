// What a client may ever be given. Two parts: the deployment's list of grantable functions, a file
// the machine provides (never a setting, which any caller of configuration::set could widen), and
// a floor in code that no file and no record can lift.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Never grantable, whatever the file says: the engine and its workers' plumbing, settings and
 * state, shells, everything that holds or hands out a credential, and the door itself. A lender's
 * `secrets::lend::*` is the one part of `secrets::` a deployment may list.
 */
const NEVER = [
  /^engine::/u,
  /^compose::/u,
  /^configuration::/u,
  /^state::/u,
  /^shell::/u,
  /^harness::/u,
  /^iii::/u,
  /^rbac-proxy::/u,
  /^client-auth::/u,
  /^connect::/u,
  /^onepassword::/u,
  /^agent-guard::/u,
  /^approval-gate::/u,
  /^secrets::(?!lend::)/u,
  /::on-config-change$/u,
  /::failure-detail$/u,
];

/** Every client may read its own grant. */
export const ALWAYS = ["client-auth::self"] as const;

export const neverGrantable = (id: string) =>
  NEVER.some((pattern) => pattern.test(id));

const FunctionIds = Schema.fromJsonString(Schema.Array(Schema.String));

/**
 * The grantable set from the file's text: a JSON array of exact function ids. Anything else, an
 * id the floor holds back among them, is refused whole, so a bad file grants nothing.
 */
export const parseGrantable = (text: string): ReadonlySet<string> => {
  // Its own failure is dropped: it quotes the text, which may be another file named by mistake.
  const parsed = Schema.decodeUnknownOption(FunctionIds)(text);
  if (Option.isNone(parsed)) {
    throw new Error("the grantable list is not a JSON array of function ids");
  }
  const held = parsed.value.filter(neverGrantable);
  if (held.length > 0) {
    throw new Error(
      `the grantable list names ${held.length} function(s) no client may be given`
    );
  }
  return new Set(parsed.value);
};

/** The grantable list could not be used; why, in words that name no value from the file. */
export class GrantableUnusable extends Schema.TaggedError<GrantableUnusable>()(
  "GrantableUnusable",
  { reason: Schema.String }
) {}
