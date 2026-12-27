// The handlers. The three backend functions answer only the secrets worker, and answer every
// failure as a reply `{ error: { code, message } }` with a fixed message: never a value, never
// what the SDK said. The wide event gets only the operation and its outcome.
import { Clock, Effect, Fiber, Option, Redacted } from "effect";
import { callerConnection, EvlogLogger, implement } from "iii-effect";

import { Callers } from "./callers.ts";
import type { ErrorReply, StatusReason } from "./contracts.ts";
import { get, put, remove, status } from "./contracts.ts";
import { TAG } from "./item.ts";
import { nextLookAt, takeLook } from "./looks.ts";
import { answersKept, askNow } from "./questions.ts";
import type { Answered, Question, Says } from "./questions.ts";
import { Refused, refusedBy, saidOf } from "./refusals.ts";
import type { Problem } from "./refusals.ts";
import { settings } from "./settings.ts";
import { OnePassword } from "./store.ts";
import type { ItemStore, Vault } from "./store.ts";

type Reason = typeof StatusReason.Type;

/**
 * The items 1Password created for the running round trip's probe secret
 * (`onepassword::round-trip`), by reference, until this worker's own `delete` has removed each
 * one. Only the name in `probeNames` is kept here. (Reading an item back right after deleting it
 * can still succeed, so what counts as gone is the delete, not a read.)
 */
export const probeItems = new Set<string>();

/** The probe name of the round trip that is running, if one is. */
export const probeNames = new Set<string>();

/** The only worker these functions answer, in this worker's namespace. */
export const SECRETS_WORKER = "secrets";

/** `<vault id>/<item id>`: both are needed to reach the item; opaque to the secrets worker. */
const referenceTo = (vaultId: string, itemId: string) => `${vaultId}/${itemId}`;

const REFERENCE = /^(?<vault>[A-Za-z0-9]+)\/(?<item>[A-Za-z0-9]+)$/u;

export const parseReference = (reference: string) => {
  const match = REFERENCE.exec(reference.trim());
  const vault = match?.groups?.vault;
  const item = match?.groups?.item;
  return vault === undefined || item === undefined
    ? Effect.fail(new Refused({ problem: "reference_invalid" }))
    : Effect.succeed({ item, vault });
};

/** How long the vault a name resolved to is remembered, so a put does not list vaults each time. */
export const VAULT_REMEMBERED_MS = 10 * 60_000;
/**
 * How long before that the vault is looked up again, beside whoever asks. Otherwise a slow
 * 1Password would hold somebody up every ten minutes, and a status would call it unreachable.
 */
export const VAULT_RENEWED_MS = 60_000;
interface Found extends Answered {
  readonly name: string;
  readonly token: string;
  readonly vault: Vault;
}
const vaultFound = answersKept<Found>(() => "found");
/** The vaults that were looked up again already: once each, however that ended. */
const renewed = new WeakSet<Found>();

/** What a lookup hears of the vault itself. What was found before counts no more then. */
const VAULT_REFUSED: ReadonlySet<Problem> = new Set([
  "permission_denied",
  "vault_ambiguous",
  "vault_not_found",
]);

/** 1Password refused the token: what this worker remembers of its answers counts no more. */
const forgetToken = (store: ItemStore) => {
  for (const answers of [recentStatus, lastFresh, lastHeard, vaultFound]) {
    answers.tokenRefused(store);
  }
};

/** Looks the vault up at 1Password, and remembers what `question` found out. */
const lookUp = (name: string, question: Question) =>
  Effect.gen(function* askVaults() {
    const store = yield* OnePassword;
    const token = store.tokenTag();
    const key = statusKey(store, name);
    const vault = yield* listedVault(name).pipe(
      Effect.tapError(({ problem }) =>
        Effect.sync(() => {
          if (problem === "auth_failed") {
            forgetToken(store);
          } else if (VAULT_REFUSED.has(problem)) {
            for (const answers of [
              recentStatus,
              lastFresh,
              lastHeard,
              vaultFound,
            ]) {
              answers.vaultRefused(store, question);
            }
          }
          hear(store, { key, question, reason: reasonOf(problem, store) });
        })
      )
    );
    const found: Found = { name, question, token, vault };
    vaultFound.keep(store, found);
    hear(store, { key, question, reason: "ok" });
    return found;
  });

/**
 * Looks a remembered vault up again before its time is over. Nobody waits for it. Not after a
 * request limit: the first request then is let through alone, and that one is the caller's.
 */
const renew = (store: ItemStore, known: Found, mayLook: () => boolean) =>
  Effect.suspend(() => {
    const left = known.question.at + VAULT_REMEMBERED_MS - Date.now();
    if (
      left > VAULT_RENEWED_MS ||
      renewed.has(known) ||
      store.readLimit() !== undefined ||
      !mayLook()
    ) {
      return Effect.void;
    }
    renewed.add(known);
    return lookUp(known.name, askNow()).pipe(
      // Swallowed on purpose: a refusal is noted, and whoever asks after it hears of it.
      Effect.ignore,
      Effect.forkDetach({ startImmediately: true }),
      Effect.asVoid
    );
  });

/** The vault `name` stood for with this token, while that is remembered. */
const vaultKnown = (store: ItemStore, name: string) => {
  const known = vaultFound.get(store);
  return known !== undefined &&
    known.name === name &&
    known.token === store.tokenTag() &&
    Date.now() - known.question.at < VAULT_REMEMBERED_MS
    ? known
    : undefined;
};

/**
 * The vault the `vault` setting names, and the question that found it: `question`, or an earlier
 * one within VAULT_REMEMBERED_MS. `fresh` looks it up again even then. `mayLook` is asked before a
 * remembered vault is looked up again beside.
 */
const vaultAsked = (
  wanted: string,
  fresh: boolean,
  question: Question,
  mayLook: () => boolean = () => true
) =>
  Effect.gen(function* resolveVault() {
    const name = wanted.trim();
    if (name === "") {
      return yield* new Refused({ problem: "vault_not_set" });
    }
    const store = yield* OnePassword;
    const known = fresh ? undefined : vaultKnown(store, name);
    if (known !== undefined) {
      yield* renew(store, known, mayLook);
      return known;
    }
    return yield* lookUp(name, question);
  });

/** The vault the `vault` setting names: by id, else by its one exact name. */
export const vaultNamed = (wanted: string) =>
  Effect.suspend(() => vaultAsked(wanted, false, askNow())).pipe(
    Effect.map(({ vault }) => vault)
  );

/** The vault named `name` among those the service account sees. */
const listedVault = (name: string) =>
  Effect.gen(function* listVaults() {
    const store = yield* OnePassword;
    const vaults = yield* store.vaults.pipe(
      Effect.mapError(refusedBy("vault_not_found"))
    );
    const byId = vaults.find((vault) => vault.id === name);
    if (byId !== undefined) {
      return byId;
    }
    const byTitle = vaults.filter((vault) => vault.title === name);
    const [only] = byTitle;
    if (only === undefined) {
      return yield* new Refused({ problem: "vault_not_found" });
    }
    if (byTitle.length > 1) {
      return yield* new Refused({ problem: "vault_ambiguous" });
    }
    return only satisfies Vault;
  });

/**
 * Refuses a reference into any vault but the one the `vault` setting names: a reference that
 * reached another vault the service account sees would read or delete an item there.
 */
const inConfiguredVault = (vaultId: string) =>
  Effect.gen(function* sameVault() {
    const { vault: wanted } = yield* settings.get;
    const configured = yield* vaultNamed(wanted);
    if (configured.id !== vaultId) {
      return yield* new Refused({ problem: "reference_invalid" });
    }
  });

/** The item at the reference, when it is one this worker created; anything else is not found. */
const ownItem = (vault: string, item: string) =>
  Effect.gen(function* own() {
    const store = yield* OnePassword;
    const found = yield* store
      .read(vault, item)
      .pipe(Effect.mapError(refusedBy("secret_not_found")));
    if (!found.tags.includes(TAG)) {
      return yield* new Refused({ problem: "secret_not_found" });
    }
    return found;
  });

/** Forget cached answers on an authentication failure and return only fixed text. */
export const refusal = (problem: Problem) =>
  Effect.gen(function* refusalReply() {
    const store = yield* OnePassword;
    if (problem === "auth_failed") {
      forgetToken(store);
    }
    return {
      error: saidOf(problem, store),
    } satisfies typeof ErrorReply.Type;
  });

/**
 * One backend call: admit only the secrets worker, run `body`, and answer a refusal as the
 * reply the secrets worker reads. Even a refused caller can supply a name, so never log it.
 */
const answer = <A, R>(
  op: "put" | "get" | "delete",
  body: Effect.Effect<A, Refused, R>
) =>
  Effect.gen(function* backendCall() {
    const { vault: wanted } = yield* settings.get;
    const store = yield* OnePassword;
    const key = statusKey(store, wanted);
    const question = askNow();
    const log = yield* EvlogLogger;
    log.set({ backend: { op } });
    const connection = yield* callerConnection;
    const callers = yield* Callers;
    const admitted = yield* callers
      .isWorker(SECRETS_WORKER, connection)
      .pipe(Effect.mapError(() => new Refused({ problem: "caller_unknown" })));
    if (!admitted) {
      return yield* new Refused({ problem: "forbidden" });
    }
    return yield* body.pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          // What was gone already counts as deleted, and says nothing of the vault.
          if (op !== "delete") {
            hear(store, { key, question, reason: "ok" });
          }
        })
      ),
      Effect.tapError(({ problem }) =>
        Effect.sync(() => {
          if (problem === "auth_failed") {
            forgetToken(store);
            hear(store, { key, question, reason: "auth_failed" });
          }
        })
      )
    );
  }).pipe(
    Effect.catchTag("Refused", ({ problem }) =>
      Effect.gen(function* refuse() {
        const reply = yield* refusal(problem);
        const log = yield* EvlogLogger;
        log.set({ backend: { code: reply.error.code } });
        return reply;
      })
    )
  );

export const putLive = implement(put, (input) =>
  Effect.gen(function* putInTime() {
    const askedAt = yield* Clock.currentTimeMillis;
    return yield* answer(
      "put",
      Effect.gen(function* store() {
        const log = yield* EvlogLogger;
        const op = yield* OnePassword;
        const value = Redacted.make(input.value);
        const { vault: wanted } = yield* settings.get;
        const vault = yield* vaultNamed(wanted);
        const item = yield* op
          .create({
            askedAt,
            tags: [TAG],
            title: input.name,
            value,
            vaultId: vault.id,
          })
          .pipe(Effect.mapError(refusedBy("vault_not_found")));
        log.set({ backend: { created: true } });
        const reference = referenceTo(vault.id, item);
        if (probeNames.has(input.name)) {
          probeItems.add(reference);
        }
        return { reference };
      })
    );
  })
);

export const getLive = implement(get, (input) =>
  answer(
    "get",
    Effect.gen(function* read() {
      const at = yield* parseReference(input.reference);
      const found = yield* ownItem(at.vault, at.item);
      // Read, but answered only from the configured vault.
      yield* inConfiguredVault(at.vault);
      const value = yield* Option.match(found.value, {
        onNone: () => Effect.fail(new Refused({ problem: "value_missing" })),
        onSome: Effect.succeed,
      });
      const log = yield* EvlogLogger;
      log.set({ backend: { read: true } });
      return { value: Redacted.value(value) };
    })
  )
);

export const removeLive = implement(remove, (input) =>
  answer(
    "delete",
    Effect.gen(function* drop() {
      const log = yield* EvlogLogger;
      const at = yield* parseReference(input.reference);
      const op = yield* OnePassword;
      // Gone already, or not this worker's: nothing is deleted.
      const owned = yield* ownItem(at.vault, at.item).pipe(
        Effect.as(true),
        Effect.catchIf(
          (refused) => refused.problem === "secret_not_found",
          () => Effect.succeed(false)
        )
      );
      // Deleted only in the configured vault.
      if (owned) {
        yield* inConfiguredVault(at.vault);
      }
      const deleted = owned
        ? yield* op.remove(at.vault, at.item).pipe(
            Effect.as(true),
            Effect.catchIf(
              (failure) => failure.kind === "not_found",
              () => Effect.succeed(false)
            ),
            Effect.mapError(refusedBy("secret_not_found"))
          )
        : false;
      log.set({ backend: { deleted } });
      if (probeNames.has(input.name) && deleted) {
        probeItems.delete(input.reference.trim());
      }
      return { deleted };
    })
  )
);

const STATUS_REASONS: ReadonlySet<string> = new Set<Reason>([
  "auth_failed",
  "connect_server_address_invalid",
  "connect_server_unreachable",
  "not_understood",
  "permission_denied",
  "rate_limited",
  "token_file_exposed",
  "token_missing",
  "unreachable",
  "vault_ambiguous",
  "vault_not_found",
  "vault_not_set",
]);

const isStatusReason = (problem: Problem): problem is Problem & Reason =>
  STATUS_REASONS.has(problem);

/** A status answer kept: the question it answers, for which token and setting, and its reason. */
interface Kept extends Answered {
  readonly key: string;
  readonly reason: Reason;
}

const saysOf = ({ reason }: Kept): Says => {
  if (reason === "ok") {
    return "found";
  }
  if (reason === "auth_failed") {
    return "token_refused";
  }
  return reason === "unreachable" || reason === "connect_server_unreachable"
    ? "none"
    : "refused";
};

/**
 * How long after its question a status answer about the vault is reused: callers that poll it (a
 * verify run, a page) do not each cost a 1Password request. Keyed by the token's state and the
 * `vault` setting, so a new token or another vault is asked about at once.
 */
export const STATUS_CACHE_MS = 15_000;
const recentStatus = answersKept<Kept>(saysOf);

/**
 * How often `fresh: true` really asks 1Password: at most once in this window per process. Anyone,
 * an agent too, may call status, and each fresh look is a request against the service account's
 * hourly and daily limits, so a caller asking fresh in a loop gets the last fresh answer, never
 * older than this, with the time it was looked up, instead of spending the limits.
 */
export const FRESH_AT_MOST_EVERY_MS = 30_000;
const lastFresh = answersKept<Kept>(saysOf);

/** The last word of 1Password, whoever asked. A status repeats it while it may not ask itself. */
const lastHeard = answersKept<Kept>(saysOf);
const hear = (store: ItemStore, heard: Kept) => {
  if (heard.reason !== "rate_limited") {
    lastHeard.keep(store, heard);
  }
};

/** Which token and `vault` setting a status answer is for. */
const statusKey = (store: ItemStore, wanted: string) =>
  `${store.token()}|${store.tokenTag()}|${wanted.trim()}`;

/** What a refused lookup is called in a status. Any other trouble is no answer. */
const reasonOf = (problem: Problem, { through }: ItemStore): Reason => {
  if (isStatusReason(problem) && problem !== "unreachable") {
    return problem;
  }
  return through === undefined ? "unreachable" : "connect_server_unreachable";
};

/** What `kept` holds for `store`, while it is for `key` and younger than `within`. */
const keptFor = (
  kept: typeof recentStatus,
  store: ItemStore,
  key: string,
  within: number
) => {
  const found = kept.get(store);
  return found !== undefined &&
    found.key === key &&
    Date.now() - found.question.at < within
    ? found
    : undefined;
};

/**
 * The last fresh look, while another may not be made. Through a Connect server one always may: its
 * reads cost no limit, and an older answer would deny that it has stopped, or is back.
 */
const keptFresh = (store: ItemStore, key: string) =>
  store.through === undefined
    ? keptFor(lastFresh, store, key, FRESH_AT_MOST_EVERY_MS)
    : undefined;

interface Looked extends Answered {
  readonly reason: Reason;
}

/**
 * How long a status waits for 1Password. The SDK gives up after ten and a half seconds on an
 * address it cannot connect to, but only after five minutes on a server that takes the connection
 * and never answers. A caller that hears nothing cannot tell that from a worker that is broken, and
 * a pool of accounts gives a status fifteen seconds.
 */
export const STATUS_WAIT_MS = 12_000;

/**
 * The vault's answer now, as a status reason, and the question it answers. `again` looks it up
 * past the remembered vault, as is always done through a Connect server: its reads cost no limit,
 * and it may have stopped since. `keep` is told of every answer, also of one that comes too late
 * for the caller.
 */
const vaultReason = (
  wanted: string,
  again: boolean,
  question: Question,
  keep: (looked: Looked) => void
) =>
  Effect.gen(function* reasonNow() {
    const store = yield* OnePassword;
    const { through } = store;
    const mayLook = () =>
      through !== undefined || takeLook(store, wanted.trim());
    // The lookup goes on beside, and what it hears in the end still counts for whoever asks next.
    const looking = yield* vaultAsked(
      wanted,
      again || through !== undefined,
      question,
      mayLook
    ).pipe(
      Effect.map((found): Looked => ({
        question: found.question,
        reason: "ok",
      })),
      Effect.catchTag("Refused", ({ problem }) =>
        Effect.succeed<Looked>({
          question,
          reason: reasonOf(problem, store),
        })
      ),
      Effect.tap((looked) =>
        Effect.sync(() => {
          keep(looked);
        })
      ),
      Effect.forkDetach({ startImmediately: true })
    );
    const looked = yield* Fiber.join(looking).pipe(
      Effect.timeoutOption(STATUS_WAIT_MS)
    );
    if (Option.isSome(looked)) {
      return looked.value;
    }
    const unanswered: Looked = {
      question,
      reason: reasonOf("unreachable", store),
    };
    keep(unanswered);
    return unanswered;
  });

/** What says nothing of whether a request limit is over. */
const UNDECIDED: ReadonlySet<Reason> = new Set([
  "not_understood",
  "unreachable",
]);

// A cached success cannot speak for a throttled read. A local refusal must not
// advance the time of the last provider check or delay the first recovery probe.
const readLimit = (store: ItemStore, token: boolean, wanted: string) => {
  const limit = token && wanted.trim() !== "" ? store.readLimit() : undefined;
  if (limit) {
    for (const cache of [recentStatus, lastFresh]) {
      const cached = cache.get(store);
      // Keep the ordinary status polling windows if a recovery check timed out, or
      // got an answer nobody understands.
      if (
        cached &&
        (!UNDECIDED.has(cached.reason) || cached.question.at < limit.at)
      ) {
        cache.forget(store);
      }
    }
  }
  return limit;
};

/** Whether a status has to ask 1Password for the vault. Through a Connect server that is free. */
const costsLook = (store: ItemStore, wanted: string, past: boolean) => {
  const name = wanted.trim();
  return (
    store.through === undefined &&
    name !== "" &&
    (past || vaultKnown(store, name) === undefined)
  );
};

const checkedAt = (at: number) => ({ checked_at: new Date(at).toISOString() });

/** What a status says while it may not ask 1Password: its last word, and from when that is. */
const lastWord = (
  store: ItemStore,
  key: string,
  limit: ReturnType<ItemStore["readLimit"]>
) => {
  const next = { next_check_at: new Date(nextLookAt(store)).toISOString() };
  const last = lastHeard.get(store);
  // An answer nobody understands does not end a limit, but it is the newer word.
  const newer =
    last?.key === key &&
    last.reason === "not_understood" &&
    limit !== undefined &&
    last.question.at >= limit.at;
  if (limit !== undefined && !newer) {
    return { ...next, ...checkedAt(limit.at), reason: "rate_limited" as const };
  }
  return last?.key === key
    ? { ...next, ...checkedAt(last.question.at), reason: last.reason }
    : { ...next, reason: "unreachable" as const };
};

/** What a status says of a Connect server; nothing as a service account. */
const reachedThrough = ({ through }: ItemStore) =>
  through === undefined ? {} : { through };

export const statusLive = implement(status, (input) =>
  Effect.gen(function* check() {
    const log = yield* EvlogLogger;
    const store = yield* OnePassword;
    const { vault: wanted } = yield* settings.get;
    const tokenState = store.token();
    const token = tokenState === "present";
    const key = statusKey(store, wanted);
    const fresh = input.fresh === true && token;
    const limit = readLimit(store, token, wanted);
    if (limit?.blocked === true) {
      const held = {
        ...reachedThrough(store),
        reachable: false,
        reason: "rate_limited",
        token,
        vault: true,
      } as const;
      log.set({ vault: { cached: true, reason: held.reason } });
      return fresh
        ? { ...held, checked_at: new Date(limit.at).toISOString() }
        : held;
    }
    // A fresh call within the window gets the last fresh look; a plain one the kept status.
    const remembered = fresh
      ? keptFresh(store, key)
      : keptFor(recentStatus, store, key, STATUS_CACHE_MS);
    // Asks 1Password now, past the kept status and the remembered vault.
    const again = fresh && remembered === undefined;
    const past = again || limit !== undefined;
    if (
      token &&
      remembered === undefined &&
      costsLook(store, wanted, past) &&
      !takeLook(store, wanted.trim())
    ) {
      const last = lastWord(store, key, limit);
      log.set({
        vault: { cached: true, no_look_left: true, reason: last.reason },
      });
      return { ...last, reachable: last.reason === "ok", token, vault: true };
    }
    const asking = askNow();
    const keep = (looked: Looked) => {
      if (looked.reason !== "rate_limited") {
        // A remembered vault is no news of 1Password.
        if (looked.question === asking) {
          hear(store, { ...looked, key });
        }
        recentStatus.keep(store, { ...looked, key });
        if (again) {
          lastFresh.keep(store, { ...looked, key });
        }
      }
    };
    const { question, reason }: Looked = token
      ? (remembered ?? (yield* vaultReason(wanted, past, asking, keep)))
      : { question: asking, reason: tokenState };
    const seen = { cached: remembered !== undefined, reason };
    log.set({ vault: fresh ? { ...seen, asked_again: again } : seen });
    const said = {
      ...reachedThrough(store),
      reachable: reason === "ok",
      reason,
      token,
      vault: wanted.trim() !== "",
    };
    return fresh
      ? {
          ...said,
          checked_at: new Date(question.at).toISOString(),
        }
      : said;
  })
);
