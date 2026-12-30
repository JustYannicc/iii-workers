// The person's website logins, for the browser worker alone: which of them fit the page they are
// looking at, and the parts of the one they picked. The wide event gets counts and codes, never a
// site, a title, a username or a value.
import { Clock, Effect } from "effect";
import { callerConnection, EvlogLogger, implement } from "iii-effect";

import { PersonsLogins } from "./access.ts";
import { vaultNamed } from "./backend.ts";
import { Callers } from "./callers.ts";
import type { ErrorReply } from "./contracts.ts";
import { findLogins, releaseLogin } from "./contracts.ts";
import { findAtKeeper, releaseAtKeeper } from "./keeper.ts";
import type { Keeper } from "./keeper.ts";
import { loginOf } from "./login-item.ts";
import type { OpenedLogin } from "./login-item.ts";
import { fits, MOST_OFFERED, offerOf, releasedOf } from "./offer.ts";
import { Refused, refusedBy, saidOf } from "./refusals.ts";
import { settings } from "./settings.ts";
import { pageAt } from "./sites.ts";
import { OnePassword } from "./store.ts";
import { mayGo } from "./told.ts";

/** The only worker these functions answer, in this worker's namespace. */
export const BROWSER_WORKER = "browser";

/** A refusal in this vault's words: its own setting, and the token that was really used. */
const said = (message: string, ownToken: boolean) => {
  const about = message.replaceAll("`vault`", "`logins_vault`");
  return ownToken
    ? about
        .replaceAll("OP_CONNECT_TOKEN", "OP_LOGINS_TOKEN")
        .replaceAll("OP_SERVICE_ACCOUNT_TOKEN", "OP_LOGINS_TOKEN")
    : about;
};

/** One call: admit only the browser worker, on a page a login may go to, and answer refusals. */
const answer = <A, R>(
  op: "find" | "release",
  origin: string,
  /** The keeper's answer, when there is a keeper with a key. */
  kept: Effect.Effect<A | undefined, Refused, Keeper>,
  body: (page: URL, vaultId: string) => Effect.Effect<A, Refused, R>
) =>
  Effect.gen(function* providerCall() {
    const log = yield* EvlogLogger;
    log.set({ logins: { op } });
    const { ownToken, store } = yield* PersonsLogins;
    return yield* Effect.gen(function* admitted() {
      const connection = yield* callerConnection;
      const callers = yield* Callers;
      const isBrowser = yield* callers
        .isWorker(BROWSER_WORKER, connection)
        .pipe(
          Effect.mapError(() => new Refused({ problem: "caller_unknown" }))
        );
      if (!isBrowser) {
        return yield* new Refused({ problem: "logins_forbidden" });
      }
      const page = pageAt(origin);
      if (page === undefined) {
        return yield* new Refused({ problem: "page_not_safe" });
      }
      const fromKeeper = yield* kept;
      if (fromKeeper !== undefined) {
        log.set({ logins: { keeper: true } });
        return fromKeeper;
      }
      const { logins_vault: wanted } = yield* settings.get;
      const vault = yield* vaultNamed(wanted);
      return yield* body(page, vault.id);
    }).pipe(
      Effect.catchTag("Refused", ({ problem, words }) => {
        const { code, message } = saidOf(problem, store);
        log.set({ logins: { code } });
        return Effect.succeed({
          error: { code, message: words ?? said(message, ownToken) },
        } satisfies typeof ErrorReply.Type);
      }),
      // What the shared vault lookup asks for is, here, the person's logins.
      Effect.provideService(OnePassword, store)
    );
  });

/** The item, read now, when it still fits the page. */
const opened = (vaultId: string, id: string, page: URL) =>
  Effect.gen(function* openForPage() {
    const { store } = yield* PersonsLogins;
    const item: OpenedLogin = yield* store
      .openLogin(vaultId, id)
      .pipe(Effect.mapError(refusedBy("login_not_for_page")));
    if (!fits(item, page)) {
      return yield* new Refused({ problem: "login_not_for_page" });
    }
    return { login: loginOf(item), title: item.title };
  });

/** What the keeper has for the page. With nothing to pick, the person hears why. */
const foundAtKeeper = (origin: string) =>
  Effect.gen(function* fromKeeper() {
    const found = yield* findAtKeeper(origin);
    if (found === undefined) {
      return;
    }
    const { elsewhere, held, logins, message: words } = found;
    if (logins.length === 0 && held.length > 0) {
      return yield* new Refused({ problem: "keeper_held_back", words });
    }
    if (logins.length === 0 && elsewhere.length > 0) {
      return yield* new Refused({ problem: "keeper_elsewhere", words });
    }
    const vaults = new Set(logins.map(({ vault }) => vault));
    return {
      logins: logins.map(({ vault, title, ...login }) => ({
        ...login,
        // Which vault it is from matters only where there are several.
        title: vaults.size > 1 ? `${title} (${vault})` : title,
      })),
    };
  });

export const findLoginsLive = implement(findLogins, (input) =>
  answer("find", input.origin, foundAtKeeper(input.origin), (page, vaultId) =>
    Effect.gen(function* find() {
      const { store } = yield* PersonsLogins;
      const listed = yield* store
        .logins(vaultId)
        .pipe(Effect.mapError(refusedBy("vault_not_found")));
      const fitting = listed.filter((login) => fits(login, page));
      const found = yield* Effect.forEach(
        fitting.slice(0, MOST_OFFERED),
        ({ id, title }) =>
          opened(vaultId, id, page).pipe(
            Effect.map(({ login }) => ({ id, login, title })),
            // Gone or changed since it was listed: it is not offered, and the others are.
            Effect.catchIf(
              ({ problem }) => problem === "login_not_for_page",
              () => Effect.succeed(undefined)
            )
          ),
        { concurrency: 4 }
      );
      const logins = found.flatMap((one) =>
        one === undefined ? [] : [offerOf(one.id, one.title, one.login)]
      );
      const log = yield* EvlogLogger;
      log.set({ logins: { found: logins.length } });
      return { logins };
    })
  )
);

export const releaseLoginLive = implement(releaseLogin, (input) =>
  answer("release", input.origin, releaseAtKeeper(input), (page, vaultId) =>
    Effect.gen(function* release() {
      const { login, title } = yield* opened(vaultId, input.id, page);
      const now = yield* Clock.currentTimeMillis;
      const released = releasedOf(login, input.parts, now);
      if (released === undefined) {
        return yield* new Refused({ problem: "login_part_missing" });
      }
      // A username alone is in the list already.
      if (released.password !== undefined || released.code !== undefined) {
        yield* mayGo(input.id, title, page);
      }
      const log = yield* EvlogLogger;
      log.set({ logins: { released: input.parts.length } });
      return released;
    })
  )
);
