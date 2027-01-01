// Who may have a request sent to a service at all, and how: asked by every door to one, before any
// account is read.
import { Effect, Option } from "effect";
import { EvlogLogger } from "iii-effect";

import { findService, services } from "./accounts.ts";
import { isAmazon } from "./contracts.ts";
import type { InsteadOfTools, request, Service } from "./contracts.ts";
import { copyOnlyRefusal, usedOnlyThroughCopy } from "./copy-only.ts";
import { callerKnown, ownerOnly, senderOnly } from "./owner-only.ts";
import { nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";

/** Decide who can make the request before looking up an account. */
export const serviceForRequest = Effect.fnUntraced(function* serviceForRequest(
  id: string,
  secret: boolean,
  why?: InsteadOfTools
) {
  const known = yield* services.get(id);
  // A service declared to be used only through the copy the person allows is sent for by no
  // caller at all, before any account is read.
  if (Option.isSome(known) && (yield* usedOnlyThroughCopy(known.value))) {
    const log = yield* EvlogLogger;
    log.set({ connect: { refused: "copy_only" } });
    return yield* copyOnlyRefusal(known.value);
  }
  yield* callerKnown(id);
  const requiresOwner =
    secret || why?.reason === "watch" || why?.reason === "no_tool";
  if (requiresOwner) {
    yield* ownerOnly(id);
  }
  const carried = Option.isSome(known) ? known.value : yield* findService(id);
  if (!requiresOwner) {
    yield* senderOnly(carried);
  }
  return carried;
});

/** Why a request cannot go to this service the way it asks to, before any account is read. */
export const whyNotSent = (
  carried: Service,
  input: typeof request.input.Type
): Said | undefined => {
  const service = nameOf(carried);
  if (carried.auth.type === "mcp" || carried.auth.type === "mcp_client") {
    return say("functions.mcp", { service });
  }
  if (carried.auth.type === "web_session") {
    return say("functions.web", { service });
  }
  if (input.sign !== undefined && carried.auth.type !== "aws_identity_center") {
    return say("functions.no-role", { service });
  }
  if (input.target !== undefined && input.sign !== undefined) {
    return say("functions.target-or-role");
  }
  if (input.target !== undefined && carried.api.discovered === undefined) {
    return say("functions.no-targets", { service });
  }
  if (input.site !== undefined && !isAmazon(carried)) {
    return say("functions.no-site", { service });
  }
  return undefined;
};
