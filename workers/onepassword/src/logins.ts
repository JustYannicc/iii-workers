// The person's website logins, for the browser worker alone: which of them fit the page they are
// looking at, and the parts of the one they picked. The wide event gets counts and codes, never a
// site, a title, a username or a value.
import { Clock, Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { totp } from "iii-effect-adapters/one-time-code";

import { PersonsLogins } from "./access.ts";
import { TAG, vaultNamed } from "./backend.ts";
import { Callers } from "./callers.ts";
import type { ErrorReply, LoginPart } from "./contracts.ts";
import { findLogins, releaseLogin } from "./contracts.ts";
import { loginOf } from "./login-item.ts";
import type { Login, LoginOverview, OpenedLogin } from "./login-item.ts";
import { Refused, refusedBy, saidOf } from "./refusals.ts";
import { settings } from "./settings.ts";
import { pageAt, reaches } from "./sites.ts";
import { OnePassword } from "./store.ts";

/** The only worker these functions answer, in this worker's namespace. */
export const BROWSER_WORKER = "browser";

/** More logins for one site than a person picks from in a list. */
export const MOST_OFFERED = 20;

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
  input: {
    readonly _caller_worker_id?: string | undefined;
    readonly origin: string;
  },
  body: (page: URL, vaultId: string) => Effect.Effect<A, Refused, R>
) =>
  Effect.gen(function* providerCall() {
    const log = yield* EvlogLogger;
    log.set({ logins: { op } });
    const { ownToken, store } = yield* PersonsLogins;
    return yield* Effect.gen(function* admitted() {
      const callers = yield* Callers;
      const caller = yield* callers
        .nameOf(input._caller_worker_id)
        .pipe(
          Effect.mapError(() => new Refused({ problem: "caller_unknown" }))
        );
      if (Option.getOrUndefined(caller) !== BROWSER_WORKER) {
        return yield* new Refused({ problem: "logins_forbidden" });
      }
      const page = pageAt(input.origin);
      if (page === undefined) {
        return yield* new Refused({ problem: "page_not_safe" });
      }
      const { logins_vault: wanted } = yield* settings.get;
      const vault = yield* vaultNamed(wanted);
      return yield* body(page, vault.id);
    }).pipe(
      Effect.catchTag("Refused", ({ problem }) => {
        const { code, message } = saidOf(problem, store);
        log.set({ logins: { code } });
        return Effect.succeed({
          error: { code, message: said(message, ownToken) },
        } satisfies typeof ErrorReply.Type);
      }),
      // What the shared vault lookup asks for is, here, the person's logins.
      Effect.provideService(OnePassword, store)
    );
  });

/** Never one of the secrets this worker keeps, should they share a vault. */
const fits = (login: LoginOverview, page: URL) =>
  !login.tags.includes(TAG) && reaches(login.websites, page);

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
    return loginOf(item);
  });

const partsOf = (login: Login): (typeof LoginPart.Type)[] => [
  ...(login.username === undefined ? [] : (["username"] as const)),
  ...(login.password === undefined ? [] : (["password"] as const)),
  ...(login.code === undefined ? [] : (["code"] as const)),
];

type Mutable<A> = { -readonly [K in keyof A]: A[K] };
type Offer = Extract<
  typeof findLogins.output.Type,
  { readonly logins: unknown }
>["logins"][number];
type Released = Exclude<
  typeof releaseLogin.output.Type,
  { readonly error: unknown }
>;

/** What the person is shown of a login; nothing for one that could neither fill nor remind. */
const offerOf = (id: string, title: string, login: Login): Offer[] => {
  const parts = partsOf(login);
  const { signInWith, username } = login;
  if (parts.length === 0 && signInWith === undefined) {
    return [];
  }
  const offer: Mutable<Offer> = { id, parts, title };
  if (username !== undefined) {
    offer.username = username;
  }
  if (signInWith !== undefined) {
    const { account, provider } = signInWith;
    offer.sign_in_with =
      account === undefined ? { provider } : { account, provider };
  }
  return [offer];
};

export const findLoginsLive = implement(findLogins, (input) =>
  answer("find", input, (page, vaultId) =>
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
            Effect.map((login) => ({ id, login, title })),
            // Gone or changed since it was listed: it is not offered, and the others are.
            Effect.catchIf(
              ({ problem }) => problem === "login_not_for_page",
              () => Effect.succeed(undefined)
            )
          ),
        { concurrency: 4 }
      );
      const logins = found.flatMap((one) =>
        one === undefined ? [] : offerOf(one.id, one.title, one.login)
      );
      const log = yield* EvlogLogger;
      log.set({ logins: { found: logins.length } });
      return { logins };
    })
  )
);

export const releaseLoginLive = implement(releaseLogin, (input) =>
  answer("release", input, (page, vaultId) =>
    Effect.gen(function* release() {
      const login = yield* opened(vaultId, input.id, page);
      const held = partsOf(login);
      const missing = new Refused({ problem: "login_part_missing" });
      if (
        input.parts.length === 0 ||
        !input.parts.every((part) => held.includes(part))
      ) {
        return yield* missing;
      }
      const wants = (part: typeof LoginPart.Type) => input.parts.includes(part);
      const { code, password, username } = login;
      const now = yield* Clock.currentTimeMillis;
      const current =
        code !== undefined && wants("code")
          ? yield* Effect.try({
              // A seed that is none is the item's fault: the person types the code.
              catch: () => missing,
              try: () => totp(Redacted.value(code), now),
            })
          : undefined;
      const log = yield* EvlogLogger;
      log.set({ logins: { released: input.parts.length } });
      const released: Mutable<Released> = {};
      if (username !== undefined && wants("username")) {
        released.username = username;
      }
      if (password !== undefined && wants("password")) {
        released.password = Redacted.value(password);
      }
      if (current !== undefined) {
        released.code = current;
      }
      return released;
    })
  )
);
