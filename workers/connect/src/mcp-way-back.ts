// The way back from mcp-client's sign-in. Connect hands mcp-client its own callback address with an
// attempt in it (return_to); mcp-client sends the tab there once its sign-in ended, with one word
// for how. The word came in an address anyone could type, so it is read only for an attempt that is
// still waiting, and "connected" holds only when mcp-client's own list says so.
import { Effect, Option } from "effect";
import { EvlogLogger } from "iii-effect";

import { findService, publicUrl } from "./accounts.ts";
import { Attempts } from "./attempts.ts";
import { attemptUri } from "./callback.ts";
import { listedConsole } from "./consoles.ts";
import type { mcpAccountsAdd } from "./contracts.ts";
import type { McpService } from "./mcp-account-records.ts";
import { mcpSigningIn } from "./mcp-checks.ts";
import { loginStart, serversList } from "./mcp-client-calls.ts";
import { stateOf } from "./mcp-names.ts";
import { clientView } from "./mcp-server-session.ts";
import { Operator } from "./operator.ts";
import { say, suiteNameOf } from "./said.ts";

/** Starts mcp-client's sign-in to an account's entry, with a way back for its tab. */
export const loginWithReturn = Effect.fn("connect.mcpLoginWithReturn")(
  function* loginWithReturn(
    service: McpService,
    server: string,
    { console, label }: typeof mcpAccountsAdd.input.Type
  ) {
    const attempts = yield* Attempts;
    const attempt = yield* attempts.mcp(service.id, { label, server });
    yield* attempts.cameFrom(
      attempt,
      listedConsole((yield* Operator).consoles, console)
    );
    const url = yield* loginStart(
      server,
      attemptUri(yield* publicUrl, attempt)
    ).pipe(Effect.tapError(() => attempts.forget(attempt)));
    yield* mcpSigningIn(server);
    return { attempt, url };
  }
);

const manualOutcome = Effect.fn("connect.manualMcpOutcome")(
  function* manualOutcome(
    outcome: string,
    server: string,
    manualFingerprint: string
  ) {
    if (outcome === "denied") {
      return say("mcp-servers.declined");
    }
    const view = yield* clientView.pipe(Effect.option);
    const [entry, another] =
      Option.getOrUndefined(view)?.servers.filter(
        (item) => item.name === server
      ) ?? [];
    const confirmed =
      (outcome === "connected" || outcome === "unconfirmed") &&
      !another &&
      entry?.manual === true &&
      entry.approved === true &&
      entry.fingerprint === manualFingerprint &&
      entry.state === "ready";
    return confirmed ? undefined : say("mcp-servers.unconfirmed");
  }
);

/** Ends a waiting MCP sign-in as mcp-client's word says, once its list was read again. */
export const endedAtMcpClient = Effect.fn("connect.mcpEnded")(
  function* endedAtMcpClient(
    attempt: string | undefined,
    outcome: string | undefined
  ) {
    const attempts = yield* Attempts;
    const found = yield* attempts.waitingMcp(attempt);
    if (outcome === undefined || Option.isNone(found)) {
      return;
    }
    const { end, server, service: id, manualFingerprint } = found.value;
    if (manualFingerprint !== undefined) {
      return yield* end(
        yield* manualOutcome(outcome, server, manualFingerprint)
      );
    }
    const service = yield* findService(id).pipe(Effect.option);
    // Its service is not registered any more: there is no row left to say anything on.
    if (Option.isNone(service)) {
      return;
    }
    const suite = suiteNameOf(service.value);
    if (outcome === "denied") {
      return yield* end(say("sign-in.declined", { suite }));
    }
    if (outcome !== "connected" && outcome !== "unconfirmed") {
      return yield* end(say("sign-in.not-completed", { suite }));
    }
    const listed = yield* serversList.pipe(
      Effect.tapError(({ code }) =>
        Effect.logWarning(`mcp-client's list was not read: ${code}`)
      ),
      Effect.option
    );
    const connected =
      Option.isSome(listed) &&
      stateOf(listed.value.get(server)) === "connected";
    (yield* EvlogLogger).set({ connect: { mcp_outcome: outcome, connected } });
    return yield* end(
      connected ? undefined : say("sign-in.unconfirmed", { suite })
    );
  }
);
