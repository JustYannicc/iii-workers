import { Effect, Schema } from "effect";

import { ok } from "../pool-http.ts";
import type { Router } from "../routing/router.ts";
import { anyProvider, refusal } from "../routing/types.ts";
import { adminFailure, verifyAdmin } from "./admin.ts";
import type { AdminAccess } from "./admin.ts";
import type { Services } from "./dispatch-attempt.ts";
import { refused, unavailable } from "./managed-http.ts";
import type { AdminAction } from "./managed-http.ts";

// Compare the exact catalog spelling. Length is in UTF-16 code units.
const name = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.makeFilter((value) => !/[\s\p{Cc}]/u.test(value))
);

const change = Schema.is(
  Schema.Struct({
    provider: name.check(Schema.makeFilter((value) => value !== anyProvider)),
    model: name,
    enabled: Schema.Boolean,
    revision: Schema.Int,
  })
);

export const modelPolicy =
  (
    access: AdminAccess,
    router: Pick<Router, "catalog" | "setEnabled">,
    run: Services["run"]
  ): AdminAction =>
  async ({ path, handle, body, signal, actor }) => {
    const read = path === "/pool/v1/models/policy";
    if (!read && path !== "/pool/v1/models/set-enabled") {
      return refused(404, "not_found");
    }
    const verify = verifyAdmin(access, handle, signal);
    const operation = Effect.gen(function* policy() {
      const principal = yield* verify;
      if (actor !== undefined && principal.caller !== actor) {
        return yield* refusal("forbidden");
      }
      if (read) {
        if (
          !Schema.is(Schema.JsonObject)(body) ||
          Object.keys(body).length !== 0
        ) {
          return refused(400, "invalid_request");
        }
        const { revision, models, validUntil } =
          yield* router.catalog(principal);
        if (!(validUntil > Date.now())) {
          return unavailable();
        }
        return ok({
          revision,
          models: models.map(({ provider, model, enabled }) => ({
            provider,
            model,
            enabled,
          })),
        });
      }
      if (!change(body) || !Number.isSafeInteger(body.revision)) {
        return refused(400, "invalid_request");
      }
      const { provider, model, enabled, revision } = body;
      // The router runs this effect before and after reading inventory.
      const sameAdmin = verify.pipe(
        Effect.flatMap((current) =>
          current.caller === principal.caller &&
          current.team === principal.team &&
          current.credential === principal.credential
            ? Effect.succeed(current)
            : Effect.fail(refusal("forbidden"))
        )
      );
      const next = yield* router.setEnabled(sameAdmin, {
        provider,
        model,
        enabled,
        revision,
      });
      return ok({ revision: next });
    }).pipe(
      Effect.match({
        onSuccess: (reply) => reply,
        onFailure: (error) => {
          if (error.reason === "conflict") {
            return refused(409, "conflict");
          }
          // A pair this admin cannot set is a bad request, so a missing route
          // (404) stays distinguishable.
          if (error.reason === "model_unavailable") {
            return refused(400, "model_unavailable");
          }
          return adminFailure(error);
        },
      })
    );
    try {
      return await run(operation, signal);
    } catch {
      return unavailable();
    }
  };
