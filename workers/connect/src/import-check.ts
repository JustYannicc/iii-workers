// A dry run of an import: what connect::accounts::import would need and do, checked without
// renewing the token or sending anything to the service, and without changing anything: not even
// binding an OAuth app where it is first used, as a real import does. The export is read to know
// it is there; its value goes nowhere, and nothing returned or logged holds one.
import { Effect, Result } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { accountFor, accountsOf, findSuite, signedInAt } from "./accounts.ts";
import { canConnect } from "./connection-status.ts";
import { checkImport, isOAuth } from "./contracts.ts";
import { exported, importedAs, importNeedsSignIn } from "./importer.ts";
import { byClientId, clientsOf } from "./oauth-clients.ts";
import { ownPlace } from "./place.ts";
import { atSite, siteOf } from "./sites.ts";
import { notYet } from "./start-service.ts";

type Check = (typeof checkImport.output.Type)["checks"][number];

const passed = (check: Check["check"], detail: string): Check => ({
  check,
  detail,
  ok: true,
});
const failed = (check: Check["check"], detail: string): Check => ({
  check,
  detail,
  ok: false,
});

export const checkImportLive = implement(checkImport, (input) =>
  Effect.gen(function* importCheck() {
    const log = yield* EvlogLogger;
    const asked = yield* findSuite(input.service, canConnect);
    const { suite } = asked;
    const about = {
      replaces: false,
      rotating:
        isOAuth(asked.service) &&
        asked.service.auth.rotating_refresh_tokens === true,
      service: suite,
    };
    const waiting = notYet(asked.service);
    if (waiting !== undefined) {
      return {
        ...about,
        account: input.account ?? "main",
        checks: [failed("service", waiting.text)],
        ready: false,
      };
    }
    const { service: given } = yield* importedAs(input.service, asked);
    const named = yield* accountFor(suite, input.account).pipe(Effect.result);
    if (Result.isFailure(named)) {
      return {
        ...about,
        account: input.account ?? "main",
        checks: [failed("account", named.failure.reason)],
        ready: false,
      };
    }
    const account = named.success;
    log.set({ connect: { account, dry_run: true, service: given.id } });
    const plan = { ...about, account };
    if (!isOAuth(given)) {
      return {
        ...plan,
        checks: [
          failed(
            "service",
            `${given.name} is connected with a key, not a sign-in: link the key instead.`
          ),
        ],
        ready: false,
      };
    }
    const blocked = importNeedsSignIn(given);
    if (blocked !== undefined) {
      return {
        ...plan,
        checks: [failed("service", blocked.text)],
        ready: false,
      };
    }
    const others = yield* accountsOf(suite);
    const existing = others.find((record) => record.account === account);
    const site = yield* siteOf(
      given,
      account,
      existing,
      input.site,
      yield* ownPlace
    ).pipe(
      Effect.map((found) => ({ found, why: undefined })),
      Effect.catch((error) =>
        Effect.succeed({ found: undefined, why: error.reason })
      )
    );
    // Read only: an app set before apps were bound would be bound by the import, not by this.
    const view = yield* clientsOf(suite);
    const at =
      site.why === undefined
        ? signedInAt(atSite(given, site.found))
        : undefined;
    let app = passed(
      "app",
      "The OAuth app set here is the one the token was issued to."
    );
    if (site.why !== undefined) {
      app = failed(
        "app",
        "Not checked: the site is not settled (see account)."
      );
    } else if (view.clients.length === 0) {
      app = failed(
        "app",
        "No OAuth app is set here: add the one the token was issued to with connect::clients::add."
      );
    } else if (byClientId(view, input.client_id, at) === undefined) {
      app = failed(
        "app",
        "Another OAuth app is set here: a refresh token works only with the app it was issued to."
      );
    }
    const exportCheck = yield* exported(
      input.refresh_token,
      suite,
      account
    ).pipe(
      Effect.map(() =>
        // The reference is not said back: the answer names no secret.
        passed("export", "The export is stored, named for an import.")
      ),
      Effect.catch((error) => Effect.succeed(failed("export", error.reason)))
    );
    const accountCheck =
      site.why === undefined
        ? passed(
            "account",
            existing === undefined
              ? `"${account}" is free; the import connects it.`
              : `"${account}" is connected as ${existing.identity.name}; the import replaces its sign-in only if the token is that person's.`
          )
        : failed("account", site.why);
    const checks = [
      passed("service", `${given.name} signs in with OAuth.`),
      app,
      exportCheck,
      accountCheck,
    ];
    return {
      ...plan,
      checks,
      ready: checks.every((check) => check.ok),
      replaces: existing !== undefined,
      ...(site.found === undefined ? {} : { site: site.found }),
    };
  })
);
