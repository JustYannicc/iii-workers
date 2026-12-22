// What the machine tells client-auth, read once at start: which worker is the proxy whose calls of
// `client-auth::authenticate` are answered, and the file listing what a client may be given. Both
// come from the environment, never from a setting, since any caller of configuration::set could
// change a setting. Missing or unreadable, client-auth refuses every client and says why in status.
import { readFileSync } from "node:fs";

import { Config, Context, Effect, Layer } from "effect";

import {
  GrantableUnusable,
  neverGrantable,
  parseGrantable,
} from "./grantable.ts";

export interface DeploymentFacts {
  /** The worker name rbac-proxy's control connection has; undefined refuses every connection. */
  readonly proxy: string | undefined;
  /** The functions a client may be given, the floor applied. */
  readonly grantable: ReadonlySet<string>;
}

export class Deployment extends Context.Service<Deployment, DeploymentFacts>()(
  "client-auth/Deployment"
) {}

/** Whether a client may be given this function on this deployment. */
export const grantableOn =
  (deployment: DeploymentFacts) =>
  (id: string): boolean =>
    deployment.grantable.has(id) && !neverGrantable(id);

const readGrantable = (path: string) =>
  path === ""
    ? Effect.succeed(new Set<string>())
    : Effect.try({
        catch: (cause) =>
          new GrantableUnusable({
            reason: cause instanceof Error ? cause.message : "unreadable",
          }),
        try: () => parseGrantable(readFileSync(path, "utf-8")),
      }).pipe(
        Effect.tapError((failure) =>
          Effect.logError(
            `client-auth: the grantable list could not be used, so no client is admitted: ${failure.reason}`
          )
        ),
        Effect.orElseSucceed(() => new Set<string>())
      );

export const deploymentLayer = Layer.effect(
  Deployment,
  Effect.gen(function* deployment() {
    const proxy = (yield* Config.String("CLIENT_AUTH_PROXY").pipe(
      Config.withDefault("")
    )).trim();
    const file = (yield* Config.String("CLIENT_AUTH_GRANTABLE_FILE").pipe(
      Config.withDefault("")
    )).trim();
    const grantable = yield* readGrantable(file);
    return {
      grantable,
      proxy: proxy === "" ? undefined : proxy,
    };
  })
);
