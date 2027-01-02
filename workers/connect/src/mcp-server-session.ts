import { Effect, Option } from "effect";
import { call } from "iii-effect";

import { publicUrl } from "./accounts.ts";
import { Attempts } from "./attempts.ts";
import { attemptUri } from "./callback.ts";
import { mcpLoginStart, mcpServersList } from "./callees.ts";
import { listedConsole } from "./consoles.ts";
import { mcpSigningIn } from "./mcp-checks.ts";
import { canOpen, nativeCallback } from "./mcp-manual.ts";
import { refusal } from "./mcp-server-address.ts";
import type { Added } from "./mcp-server-records.ts";
import { sameEntry } from "./mcp-server-rows.ts";
import type { View } from "./mcp-server-rows.ts";
import { Operator } from "./operator.ts";
import { servedBy } from "./redirects.ts";

export const clientView = call(mcpServersList, {}).pipe(
  Effect.mapError(() => refusal("cant_check"))
);

export const matching = (view: View, server: string, active: Added) => {
  const [entry, duplicate] = view.servers.filter(({ name }) => name === server);
  if (duplicate || (entry && !sameEntry(entry, active))) {
    return Effect.fail(refusal("changed"));
  }
  return Effect.succeed(entry);
};

// Applying settings and starting the connection are asynchronous in mcp-client.
export const waitForEntry = Effect.fn("connect.waitForEntry")(
  function* waitForEntry(
    server: string,
    active: Added,
    step: "loaded" | "connected" | "gone"
  ) {
    for (let n = 0; n < 21; n += 1) {
      if (n > 0) {
        yield* Effect.sleep("250 millis");
      }
      const view = yield* clientView;
      const entry = yield* matching(view, server, active);
      if (step === "gone") {
        if (!entry) {
          return { view, entry };
        }
      } else if (
        entry &&
        (step === "loaded" ||
          (entry.approved === true &&
            entry.state !== "connecting" &&
            entry.state !== "unapproved"))
      ) {
        return { view, entry };
      }
    }
    return yield* refusal("cant_check");
  }
);

export const manualInput = (server: string, active: Added) => ({
  manual_server: server,
  manual_fingerprint: active.fingerprint,
});

export const startSession = Effect.fn("connect.startServerSession")(
  function* startSession(
    server: string,
    active: Added,
    console: string | undefined
  ) {
    const { entry, view } = yield* waitForEntry(server, active, "connected");
    if (entry?.state === "ready") {
      return { next: "none" as const, server };
    }
    if (entry?.state === "auth_failed") {
      return { next: "needs_key" as const, server };
    }
    if (
      entry?.state !== "needs_login" ||
      !nativeCallback(view.callback_url) ||
      Option.getOrUndefined(yield* servedBy(mcpLoginStart.id, true)) !==
        "mcp-client"
    ) {
      return yield* refusal("cant_check");
    }
    const attempts = yield* Attempts;
    const attempt = yield* attempts.mcp("mcp-server", {
      label: server,
      server,
      manualFingerprint: active.fingerprint,
    });
    yield* attempts.cameFrom(
      attempt,
      listedConsole((yield* Operator).consoles, console)
    );
    const started = yield* call(mcpLoginStart, {
      ...manualInput(server, active),
      return_to: attemptUri(yield* publicUrl, attempt),
    }).pipe(
      Effect.mapError(() => refusal("cant_check")),
      Effect.tapError(() => attempts.forget(attempt))
    );
    if (
      started.redirect_uri !== view.callback_url ||
      !canOpen(
        started.authorize_url,
        view.callback_url,
        new URL(active.address).origin
      )
    ) {
      yield* attempts.forget(attempt);
      return yield* refusal("cant_check");
    }
    yield* mcpSigningIn(server);
    return {
      next: "sign_in" as const,
      server,
      attempt,
      authorize_url: started.authorize_url,
    };
  }
);
