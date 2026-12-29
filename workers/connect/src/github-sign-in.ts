// Signing in to GitHub from its row on Connections: the row shows the code gh was given
// (github-cli.ts), and the sign-in is saved as any other's once the person entered it at GitHub.
// The token acts as the person everywhere, so it is used only through the declared copy
// (copy-only.ts), and a token nobody uses any more ends at GitHub (github-tokens.ts).
import { Context, Deferred, Effect, Layer, Option, Result } from "effect";
import type { Context as ContextType } from "effect";
import type { HttpClient } from "effect/http";
import { withLogger } from "evlog/effect";

import { storedAccount, suiteOf } from "./accounts.ts";
import type { AccountsEnv } from "./accounts.ts";
import type { GitHubCliService, Service, SignInFailed } from "./contracts.ts";
import type { Credentials } from "./credentials.ts";
import type { DeclaredAttempts } from "./declared-attempts.ts";
import { BegunOnPage, keyInTheWay } from "./declared-gate.ts";
import type { InUse } from "./declared-use.ts";
import { signInFailed } from "./failures.ts";
import type { GitHubCliFailed } from "./github-cli-failed.ts";
import { GITHUB_DEVICE_PAGE, GitHubCli } from "./github-cli.ts";
import { GitHubTokens } from "./github-tokens.ts";
import { say, suiteNameOf } from "./said.ts";
import type { CurrentSettings } from "./settings.ts";
import { SignIns } from "./sign-in.ts";
import type { TokenStore } from "./token-store.ts";

type Env =
  | AccountsEnv
  | Credentials
  | CurrentSettings
  | DeclaredAttempts
  | HttpClient.HttpClient
  | InUse
  | TokenStore;

export interface CodeOnRow {
  readonly attempt: string;
  readonly code: string;
  readonly link: string;
}

export interface GitHubSignInsCalls {
  /** Starts a sign-in, or answers the code that already waits for this account. */
  readonly begin: (
    service: GitHubCliService,
    account: string,
    named: boolean,
    renew: boolean
  ) => Effect.Effect<CodeOnRow, SignInFailed>;
}

export class GitHubSignIns extends Context.Service<
  GitHubSignIns,
  GitHubSignInsCalls
>()("connect/GitHubSignIns") {}

const saidOf = ({ why }: GitHubCliFailed, service: Service) => {
  const suite = suiteNameOf(service);
  if (why === "expired") {
    return signInFailed("expired", say("pin-sign-in.expired", { suite }));
  }
  if (why === "refused") {
    return signInFailed("declined", say("pin-sign-in.declined", { suite }));
  }
  return signInFailed(
    "service",
    why === "broken"
      ? say("sign-in.not-completed", { suite })
      : say("pin-sign-in.not-started", { suite })
  );
};

export const gitHubSignInsLive = Layer.effect(
  GitHubSignIns,
  Effect.gen(function* gitHubSignIns() {
    const cli = yield* GitHubCli;
    const signIns = yield* SignIns;
    const tokens = yield* GitHubTokens;
    const scope = yield* Effect.scope;
    // Waiting for the person outlives the call that began it.
    const env: ContextType.Context<Env> = yield* Effect.context<Env>();
    const waiting = new Map<
      string,
      Deferred.Deferred<CodeOnRow, SignInFailed>
    >();

    /** What the person made of the code. gh and its folder are gone when this ends. */
    const answerTo = Effect.fnUntraced(function* answerTo(
      service: GitHubCliService,
      scopes: readonly string[],
      attempt: string,
      shown: Deferred.Deferred<CodeOnRow, SignInFailed>
    ) {
      const { code, token } = yield* cli
        .signIn(scopes)
        .pipe(
          Effect.tapError(({ why }) =>
            Effect.logWarning(`gh did not start a sign-in: ${why}`)
          )
        );
      yield* Deferred.succeed(shown, {
        attempt,
        code,
        link: GITHUB_DEVICE_PAGE,
      });
      return yield* token.pipe(
        Effect.tapError(({ why }) =>
          why === "broken"
            ? Effect.logWarning(
                "gh ended without a token: if GitHub had given it one, that one is still valid there"
              )
            : Effect.void
        )
      );
    }, Effect.scoped);

    const signIn = Effect.fnUntraced(function* signIn(
      service: GitHubCliService,
      account: string,
      named: boolean,
      renew: boolean,
      shown: Deferred.Deferred<CodeOnRow, SignInFailed>,
      answered: Effect.Effect<void>
    ) {
      // A key connect did not write is never replaced from a row that has no way to ask.
      if (yield* keyInTheWay(service, account)) {
        return yield* signInFailed(
          "not_set_up",
          say("declared.kept-unreadable")
        );
      }
      // Refuses a row that waits for something, before gh asks GitHub for a code nobody could use.
      const started = yield* signIns.startByToken(
        service,
        account,
        named,
        renew
      );
      const token = yield* answerTo(
        service,
        started.scopes,
        started.attempt,
        shown
      ).pipe(
        Effect.mapError((failure) => saidOf(failure, service)),
        Effect.ensuring(answered),
        Effect.result
      );
      // The one it had is known before it is replaced.
      const before = yield* storedAccount({
        account,
        service: suiteOf(service),
      }).pipe(
        Effect.catchCause(() =>
          Effect.logWarning(
            "the GitHub sign-in an account has now could not be read, so it is not ended when it is replaced"
          ).pipe(Effect.as(Option.none()))
        )
      );
      const replaced = Option.isSome(before)
        ? yield* tokens.remember(service, before.value)
        : Effect.void;
      yield* started.finish(Effect.fromResult(token)).pipe(
        // The token of an account another sign-in just made stays in use.
        Effect.tap(({ overtaken }) =>
          overtaken === true ? Effect.void : replaced
        ),
        Effect.ensuring(
          // Kept or not, and whoever kept it: the token ends once nothing holds it.
          Result.isSuccess(token)
            ? tokens.watch(service, token.success)
            : Effect.void
        )
      );
    });

    return GitHubSignIns.of({
      begin: Effect.fn("github.signIn.begin")(
        function* begin(service, account, named, renew) {
          const key = [service.id, account, renew].join("\u0000");
          const before = waiting.get(key);
          if (before !== undefined) {
            return yield* Deferred.await(before);
          }
          const shown = yield* Deferred.make<CodeOnRow, SignInFailed>();
          waiting.set(key, shown);
          // A click from then on gets a code of its own.
          const answered = Effect.sync(() => {
            if (waiting.get(key) === shown) {
              waiting.delete(key);
            }
          });
          yield* signIn(service, account, named, renew, shown, answered).pipe(
            // Begun by the page's own function (code-sign-in.ts), which nobody else may call.
            Effect.provideService(BegunOnPage, true),
            Effect.catch((error) => Deferred.fail(shown, error)),
            Effect.catchCause((cause) =>
              Effect.logError("a GitHub sign-in broke off", cause).pipe(
                Effect.andThen(
                  Deferred.fail(
                    shown,
                    signInFailed(
                      "service",
                      say("pin-sign-in.not-started", {
                        suite: suiteNameOf(service),
                      })
                    )
                  )
                )
              )
            ),
            Effect.ensuring(answered),
            // An event of its own: the click's is sent as soon as the code is shown.
            withLogger("connect.github-sign-in"),
            Effect.provideContext(env),
            Effect.forkIn(scope)
          );
          return yield* Deferred.await(shown);
        }
      ),
    });
  })
);
