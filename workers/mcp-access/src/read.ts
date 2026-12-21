import { mcpGrantsList } from "connect/contracts";
import { Effect } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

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

const unavailable = () => new Unavailable();

const refusals = {
  NOT_OWNER: NotOwner,
  INVALID_ENTRY: InvalidEntry,
  TOOL_REFUSED: ToolRefused,
  BINDING_MISMATCH: AccountChanged,
  FINGERPRINT_MISMATCH: AccountChanged,
  MANUAL_CONFLICT: Unavailable,
  UNAVAILABLE: Unavailable,
};

const authorize = (server: string, tool: string) =>
  Effect.gen(function* authorizeRead() {
    const { grants } = yield* call(mcpGrantsList, {}).pipe(
      Effect.mapError(unavailable)
    );
    const grant = grants.find((entry) => entry.server === server);
    // Connect's schema already holds this; checked again so a grant for anything less never reads.
    const agents: readonly string[] = grant?.agents ?? [];
    if (!grant || agents.length !== 1 || agents[0] !== "*") {
      return yield* new NoGrant();
    }

    const live = yield* call(binding, { server }).pipe(
      Effect.mapError(unavailable)
    );
    if ("error" in live) {
      const Refusal = refusals[live.error.code];
      return yield* new Refusal();
    }
    if (
      !live.signed_in ||
      live.generation === undefined ||
      live.generation === null
    ) {
      return yield* new NotSignedIn();
    }
    const expected = grant.binding;
    if (
      live.server !== server ||
      live.fingerprint !== expected.fingerprint ||
      // A sign-in since the grant needs a fresh grant.
      live.generation !== expected.generation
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
    return {
      fingerprint: expected.fingerprint,
      generation: expected.generation,
      identity: null,
    };
  });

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
