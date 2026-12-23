// The tokens gh got for people (github-sign-in.ts), and their end at GitHub. Each lasts until it is
// ended, so one that nobody uses any more must not stay behind: replaced, not kept, or its account
// removed. It ends only once connect has seen that no stored sign-in of the suite holds it, and that
// connect wrote it to no copy that is still there; what cannot be read counts as holding it. GitHub is asked in the
// background, so nothing here waits for it. What is not ended now is looked at again every ten minutes
// while connect runs.
import {
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schedule,
  Semaphore,
} from "effect";
import type { Context as ContextType } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { withLogger } from "evlog/effect";

import { onOf, suiteOf } from "./accounts.ts";
import type { AccountRecord, AccountsEnv } from "./accounts.ts";
import type { GitHubCliService, Service } from "./contracts.ts";
import { copies } from "./declared-copy-records.ts";
import { fingerprintOf } from "./delivery-secrets.ts";
import { decodeGrant } from "./grant.ts";
import { TokenStore, tokenName } from "./token-store.ts";
import { changingLinks } from "./web-links.ts";

type Env = AccountsEnv | HttpClient.HttpClient | TokenStore;

export interface GitHubTokensCalls {
  /**
   * Watches the token the account holds now, if it is one gh got and can be read. Answers what to
   * run once that token was replaced or its account removed: connect then says if it stays in use.
   */
  readonly remember: (
    service: Service,
    record: AccountRecord
  ) => Effect.Effect<Effect.Effect<void>>;
  /** Watches a token, and has every watched one that nothing holds ended soon. */
  readonly watch: (
    service: Service,
    token: Redacted.Redacted
  ) => Effect.Effect<void>;
  /** Has every watched token that nothing holds ended soon, without waiting for it. */
  readonly soon: Effect.Effect<void>;
  /** The same, waited for. Never fails. */
  readonly sweep: Effect.Effect<void>;
}

export class GitHubTokens extends Context.Service<
  GitHubTokens,
  GitHubTokensCalls
>()("connect/GitHubTokens") {}

/** What an account signed in with gh keeps as its client (sign-in.ts, startByToken). */
const GITHUB_CLI: GitHubCliService["auth"]["client"]["type"] = "github_cli";

const AGAIN = Schedule.spaced("10 minutes");

/** GitHub ends a token for whoever holds it: the request is taken only without a sign-in. */
const revoke = Effect.fnUntraced(function* revoke(api: string, token: string) {
  const client = yield* HttpClient.HttpClient;
  yield* HttpClientRequest.post(`${api}/credentials/revoke`).pipe(
    HttpClientRequest.bodyJson({ credentials: [token] }),
    Effect.flatMap(HttpClient.filterStatusOk(client).execute),
    // GitHub not answering holds nothing up for longer than this.
    Effect.timeout("20 seconds")
  );
});

const tokenOf = (kept: Option.Option<Redacted.Redacted>) =>
  kept.pipe(
    Option.flatMap((value) => decodeGrant(Redacted.value(value))),
    Option.map((grant) => grant.access_token)
  );

/** Whether a stored sign-in of the suite holds the token, by what the store lists. */
const signedInWith = Effect.fnUntraced(function* signedInWith(
  suite: string,
  token: string
) {
  const store = yield* TokenStore;
  for (const { name } of yield* store.readersUnder(tokenName(suite, ""))) {
    if (Option.contains(tokenOf(yield* store.read(name)), token)) {
      return true;
    }
  }
  return false;
});

/**
 * Whether connect wrote the token to a copy it has not taken back: any service's, under any name it
 * had. Connect records a copy before it writes it, and until it has deleted it.
 */
const copied = Effect.fnUntraced(function* copied(token: string) {
  const print = yield* fingerprintOf(Redacted.make(token));
  return (yield* copies.list).some((copy) =>
    [copy, copy.writing, copy.left, ...(copy.leaving ?? [])].some(
      (value) => value?.written === print
    )
  );
});

interface Watched {
  /** GitHub's API, as the service had it when gh got the token. */
  readonly api: string;
  readonly service: Service;
  /** It is to be replaced or removed, and connect has not said yet that something still holds it. */
  readonly unsaid?: true;
}

export const gitHubTokensLive = Layer.effect(
  GitHubTokens,
  Effect.gen(function* gitHubTokens() {
    const env: ContextType.Context<Env> = yield* Effect.context<Env>();
    const scope = yield* Effect.scope;
    /** In memory alone. */
    const watched = new Map<string, Watched>();
    const one = Semaphore.makeUnsafe(1);

    const endOne = Effect.fnUntraced(function* endOne(
      token: string,
      { api, service, unsaid }: Watched
    ) {
      // Never while an account of the suite is renamed or removed: its sign-in is on its way then.
      const held = yield* changingLinks(
        Effect.gen(function* look() {
          return (
            (yield* signedInWith(suiteOf(service), token)) ||
            (yield* copied(token))
          );
        }),
        service
      );
      if (held) {
        if (unsaid === true) {
          watched.set(token, { api, service });
          yield* Effect.logWarning(
            "a GitHub sign-in that was to go is still in use here, so it was not ended at GitHub; connect looks again every ten minutes"
          );
        }
        return;
      }
      yield* revoke(api.replace(/\/+$/u, ""), token);
      watched.delete(token);
      yield* Effect.logInfo("a GitHub sign-in nobody uses was ended at GitHub");
    });

    const sweep = Effect.gen(function* sweep() {
      for (const [token, of] of watched) {
        yield* endOne(token, of).pipe(
          Effect.catchCause(() =>
            Effect.logWarning(
              "a GitHub sign-in was not ended at GitHub yet; tried again in ten minutes"
            )
          )
        );
      }
    }).pipe(
      Semaphore.withPermits(one, 1),
      // An event of its own: the call that asked for it has sent its own by then.
      withLogger("connect.github-tokens"),
      Effect.provideContext(env)
    );
    const soon = sweep.pipe(Effect.forkIn(scope), Effect.asVoid);

    yield* sweep.pipe(Effect.repeat(AGAIN), Effect.forkScoped);

    return GitHubTokens.of({
      remember: (service, record) =>
        Effect.gen(function* remember() {
          if (record.client_id !== GITHUB_CLI) {
            return Effect.void;
          }
          const store = yield* TokenStore;
          const kept = yield* store.read(
            tokenName(record.service, record.account)
          );
          const [api = service.api.base_url] = (
            onOf(record)[service.id] ?? service.api.base_url
          ).split(" ");
          const held = Option.toArray(tokenOf(kept));
          for (const token of held) {
            watched.set(token, { api, service });
          }
          return Effect.sync(() => {
            for (const token of held.filter((each) => watched.has(each))) {
              watched.set(token, { api, service, unsaid: true });
            }
          });
        }).pipe(
          Effect.catchCause(() =>
            Effect.logWarning(
              "the GitHub sign-in an account has now could not be read, so it is not ended when it is replaced"
            ).pipe(Effect.as(Effect.void))
          ),
          Effect.provideContext(env)
        ),
      soon,
      sweep,
      watch: (service, token) =>
        Effect.sync(() => {
          watched.set(Redacted.value(token), {
            api: service.api.base_url,
            service,
          });
        }).pipe(Effect.andThen(soon)),
    });
  })
);
