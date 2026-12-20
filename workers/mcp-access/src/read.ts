import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import { listGrants } from "./connect-grants.ts";
import type { Identity } from "./connect-grants.ts";
import {
  AccountChanged,
  InvalidEntry,
  NoGrant,
  NotAReviewedRead,
  NotMarkedReadOnly,
  NotOwner,
  NotSignedIn,
  read,
  ToolRefused,
  Unavailable,
} from "./contracts.ts";
import { binding, invoke, markedRead } from "./managed.ts";
import { allowedTool, settings } from "./settings.ts";

const covers = (live: typeof Identity.Type, granted: typeof Identity.Type) =>
  live !== null &&
  granted !== null &&
  live.issuer === granted.issuer &&
  live.subject === granted.subject &&
  live.account_id === granted.account_id &&
  granted.zone_ids.every((zone) => live.zone_ids.includes(zone));

const unavailable = () => new Unavailable();

const authorize = (server: string, tool: string) =>
  Effect.gen(function* authorizeRead() {
    const { grants } = yield* call(listGrants, {}).pipe(
      Effect.mapError(unavailable)
    );
    const grant = grants.find((entry) => entry.server === server);
    if (!grant || grant.agents.length !== 1 || grant.agents[0] !== "*") {
      return yield* new NoGrant();
    }

    const live = yield* call(binding, { server }).pipe(
      Effect.mapError(unavailable)
    );
    if ("error" in live) {
      return yield* new Unavailable();
    }
    if (!live.signed_in || live.generation === null) {
      return yield* new NotSignedIn();
    }
    const expected = grant.binding;
    if (
      live.server !== server ||
      live.fingerprint !== expected.fingerprint ||
      (live.generation !== expected.generation &&
        !covers(live.identity, expected.identity))
    ) {
      return yield* new AccountChanged();
    }

    if (!(yield* settings.loaded)) {
      return yield* new Unavailable();
    }
    const { reviewedReads } = yield* settings.get;
    if (
      !allowedTool(tool) ||
      !reviewedReads.some(
        ({ prefix, reads }) => server.startsWith(prefix) && reads.includes(tool)
      )
    ) {
      return yield* new NotAReviewedRead();
    }
    if (!(yield* markedRead(server, tool))) {
      return yield* new NotMarkedReadOnly();
    }
    return expected;
  });

const refusals = {
  NOT_OWNER: NotOwner,
  INVALID_ENTRY: InvalidEntry,
  TOOL_REFUSED: ToolRefused,
  BINDING_MISMATCH: AccountChanged,
  FINGERPRINT_MISMATCH: AccountChanged,
  MANUAL_CONFLICT: Unavailable,
  UNAVAILABLE: Unavailable,
};

const dispatch = (input: typeof read.input.Type) =>
  Effect.gen(function* dispatchRead() {
    const { server, tool } = input;
    const expect = yield* authorize(server, tool);
    const reply = yield* call(invoke, {
      server,
      tool,
      arguments: input.arguments,
      expect,
    }).pipe(Effect.mapError(unavailable));
    if ("result" in reply) {
      return reply;
    }
    const Refusal = refusals[reply.error.code];
    return yield* new Refusal();
  });

export const readLive = implement(read, (input) =>
  Effect.gen(function* readHandler() {
    const log = yield* EvlogLogger;
    const answer = yield* Effect.result(dispatch(input));
    const failed = answer._tag === "Failure";
    log.set({
      server: input.server,
      tool: input.tool,
      decision: failed ? answer.failure._tag : "allowed",
    });
    if (failed) {
      return yield* answer.failure;
    }
    return answer.success;
  })
);
