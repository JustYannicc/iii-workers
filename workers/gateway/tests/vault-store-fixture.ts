// A vault endpoint between two stand-ins. Behind it, the secrets worker with
// 1Password as its store, counting each request the real workers would send:
// one read per value, a vault lookup every ten minutes, and for a swap one
// read, one new item, and one read and one delete for the old item. In front
// of it, a proxy that asks as examples/cliproxy does.
import "iii-effect/private";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";

import { Clock, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed, testLayer } from "iii-effect";

import { RenewalRow } from "../src/proxy/account-audit.ts";
import type { AccountAudit } from "../src/proxy/account-audit.ts";
import { AccountBlocked } from "../src/proxy/account-blocked.ts";
import { AccountBusy } from "../src/proxy/account-busy.ts";
import { DrainTimeout } from "../src/proxy/account-drain.ts";
import { answerMs, markWith } from "../src/proxy/vault-marks.ts";
import type { StoreState } from "../src/proxy/vault-marks.ts";
import { StoreAway } from "../src/proxy/vault-probes.ts";
import { serveVault } from "../src/proxy/vault.ts";

export const sealed = () => randomBytes(48).toString("base64url");
const minute = 60_000;
const lookupMs = 10 * minute;
const named = Schema.decodeUnknownSync(Schema.Struct({ name: Schema.String }));
const referenced = Schema.decodeUnknownSync(
  Schema.Struct({ ref: Schema.String })
);
const swapInput = Schema.decodeUnknownSync(
  Schema.Struct({
    name: Schema.String,
    expected: Schema.String,
    value: Schema.String,
  })
);

interface StoredRecord {
  item: string;
  fingerprint: string;
  updated: number;
  consumers: string[];
}

interface Asked {
  readonly functionId: string;
  readonly payload: unknown;
}
/** `no_answer`: it takes a write, and finishes it after everyone gave up. */
type Trouble =
  | "limited"
  /** No item can be read, and the vault is still found. */
  | "limited_reads"
  | "no_writes"
  | "no_answer"
  | "unreachable"
  | "auth_failed"
  | "not_understood"
  | "permission_denied"
  | "vault_not_found"
  | "token_missing"
  | "vault_not_set";
interface Cooldown {
  readonly until: number;
  readonly wait: number;
}

const fail = (functionId: string, code: string) =>
  Effect.fail(new CallFailed({ functionId, code, message: "synthetic" }));

export const countingStore = (accounts: readonly string[]) => {
  const items = new Map<string, string>();
  const records = new Map<string, StoredRecord>();
  const count = { lookups: 0, reads: 0, writes: 0 };
  let looked = -Infinity;
  let trouble: Trouble | undefined;
  // The one account whose item the store can't be reached for, if any. Its
  // worker's status looks up the vault alone and knows nothing of an item.
  let missed: string | undefined;
  let slowMs = 0;
  let landsRefused = false;
  // A swap whose caller ran out of time, and when it is carried out after all.
  let lateMs: number | undefined;
  let late: { at: number; run: () => void } | undefined;
  let statusGone = false;
  let statusOdd = false;
  let readsGone = false;
  let lookFailures = 0;
  let statusMs = 0;
  let looks = 0;
  let said: { reason: string; at: number } | undefined;
  // The real call gives up by itself, which the test layer does not do.
  const unanswered = () => statusGone || statusMs > answerMs;
  // After a refusal for its limit, 1Password's worker answers by itself for a
  // minute, then doubling up to an hour, for reads and writes apart.
  const cooling: Record<"read" | "write", Cooldown | undefined> = {
    read: undefined,
    write: undefined,
  };
  const keep = (name: string, value: string, updated: number) => {
    const item = randomUUID();
    items.set(item, value);
    records.set(name, {
      item,
      fingerprint: createHash("sha256")
        .update(value)
        .digest("hex")
        .slice(0, 16),
      updated,
      consumers: records.get(name)?.consumers ?? ["pools"],
    });
  };
  for (const account of accounts) {
    keep(`pool.${account}`, sealed(), 0);
  }
  const spend = (kind: keyof typeof count, functionId: string) =>
    Effect.gen(function* ask() {
      const now = yield* Clock.currentTimeMillis;
      const budget = kind === "writes" ? "write" : "read";
      const cooldown = cooling[budget];
      if (cooldown && now < cooldown.until) {
        return yield* fail(functionId, "BACKEND_ERROR");
      }
      count[kind] += 1;
      if (trouble === "no_answer") {
        if (budget === "write") {
          return yield* fail(functionId, "SECRET_BACKEND_UNAVAILABLE");
        }
        return;
      }
      if (
        trouble === "limited" ||
        (trouble === "limited_reads" && kind === "reads") ||
        (trouble === "no_writes" && budget === "write")
      ) {
        const wait = Math.min((cooldown?.wait ?? minute / 2) * 2, 60 * minute);
        cooling[budget] = { until: now + wait, wait };
      } else if (
        trouble === undefined ||
        trouble === "no_writes" ||
        trouble === "limited_reads"
      ) {
        cooling[budget] = undefined;
        return;
      }
      if (trouble === "auth_failed") {
        looked = -Infinity;
        said = undefined;
      }
      return yield* fail(functionId, "BACKEND_ERROR");
    });
  /** What its worker says without asking the store. */
  const knownStatus = (now: number) => {
    if (statusOdd) {
      return "not_understood";
    }
    const cooldown = cooling.read;
    if (cooldown) {
      return now < cooldown.until ? "rate_limited" : undefined;
    }
    return said && now - said.at < 15_000 ? said.reason : undefined;
  };
  const lookUp = (functionId: string, again = false) =>
    Effect.gen(function* findVault() {
      const now = yield* Clock.currentTimeMillis;
      if (again || now - looked >= lookupMs) {
        yield* spend("lookups", functionId);
        looked = now;
      }
    });
  const valueOf = (name: string, functionId: string) =>
    Effect.gen(function* readItem() {
      const record = records.get(name);
      yield* spend("reads", functionId);
      yield* Effect.sleep(slowMs);
      if (readsGone || (missed !== undefined && name === `pool.${missed}`)) {
        return yield* fail(functionId, "BACKEND_ERROR");
      }
      yield* lookUp(functionId);
      const value = record && items.get(record.item);
      return value ?? (yield* fail(functionId, "BACKEND_ERROR"));
    });
  /** What the secrets worker shows of a record, never its value. */
  const shown = (name: string) => {
    const record = records.get(name);
    return record
      ? {
          name,
          ref: `secret://${name}`,
          store: "vault",
          backend: "counted",
          consumers: record.consumers,
          fingerprint: record.fingerprint,
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: new Date(record.updated).toISOString(),
        }
      : null;
  };
  const lookAtVault = (functionId: string) =>
    Effect.suspend(() => {
      if (lookFailures === 0) {
        return Effect.succeed({ key: { ok: true } });
      }
      lookFailures -= 1;
      return fail(functionId, "TIMEOUT");
    });
  const carryOutLate = Effect.gen(function* carryOut() {
    const due = late;
    if (due && (yield* Clock.currentTimeMillis) >= due.at) {
      late = undefined;
      due.run();
    }
  });
  const putOff = (name: string, expected: string, value: string) =>
    Effect.gen(function* delay() {
      if (lateMs === undefined) {
        return false;
      }
      const at = (yield* Clock.currentTimeMillis) + lateMs;
      lateMs = undefined;
      late = {
        at,
        run: () => {
          // It still compares, whenever it is carried out.
          if (items.get(records.get(name)?.item ?? "") === expected) {
            keep(name, value, at);
          }
        },
      };
      return true;
    });
  const answer = ({ functionId, payload }: Asked) =>
    Effect.gen(function* serve() {
      yield* carryOutLate;
      switch (functionId) {
        case "secrets::status": {
          return yield* lookAtVault(functionId);
        }
        case "secrets::get": {
          return shown(named(payload).name);
        }
        case "secrets::resolve": {
          const name = referenced(payload).ref.slice("secret://".length);
          return { name, value: yield* valueOf(name, functionId) };
        }
        case "secrets::compare-and-set": {
          const { name, expected, value } = swapInput(payload);
          if (yield* putOff(name, expected, value)) {
            return yield* fail(functionId, "TIMEOUT");
          }
          if ((yield* valueOf(name, functionId)) !== expected) {
            return { swapped: false };
          }
          yield* spend("writes", functionId);
          const old = records.get(name);
          keep(name, value, yield* Clock.currentTimeMillis);
          // The old item is read once more, then deleted.
          count.reads += 1;
          count.writes += 1;
          items.delete(old?.item ?? "");
          return landsRefused
            ? yield* fail(functionId, "BACKEND_ERROR")
            : { swapped: true };
        }
        case "counted::status": {
          looks += 1;
          yield* Effect.sleep(Math.min(statusMs, answerMs));
          if (unanswered()) {
            return yield* fail(functionId, "function_not_found");
          }
          const now = yield* Clock.currentTimeMillis;
          const cooldown = cooling.read;
          const known = knownStatus(now);
          if (known !== undefined) {
            return { reason: known };
          }
          const found = yield* Effect.isSuccess(
            lookUp(functionId, cooldown !== undefined)
          );
          if (found) {
            said = { reason: "ok", at: now };
            return { reason: "ok" };
          }
          if (trouble === "limited") {
            return { reason: "rate_limited" };
          }
          said = { reason: trouble ?? "unreachable", at: now };
          return { reason: said.reason };
        }
        default: {
          return yield* Effect.die("unexpected worker call");
        }
      }
    });
  return {
    answer,
    count,
    /** How often its worker was asked for its status. */
    looks: () => looks,
    total: () => count.lookups + count.reads + count.writes,
    /** Its worker does not understand what it hears, whatever reads bring. */
    oddStatus: (odd = true) => {
      statusOdd = odd;
    },
    valueNow: (account: string) =>
      items.get(records.get(`pool.${account}`)?.item ?? ""),
    /** Another worker rotates the secret through the secrets worker. */
    rotate: (account: string, value: string, at: number) => {
      keep(`pool.${account}`, value, at);
    },
    /** A metered account: its key is a second record, read at each check. */
    addKey: (account: string) => {
      keep(`pool-key.${account}`, "service-key", 0);
    },
    share: (account: string, consumers: string[]) => {
      const record = records.get(`pool.${account}`);
      if (record) {
        record.consumers = consumers;
      }
    },
    /** Someone edits or deletes the item in 1Password itself. */
    editItem: (account: string, value: string | undefined) => {
      const item = records.get(`pool.${account}`)?.item ?? "";
      if (value === undefined) {
        items.delete(item);
      } else {
        items.set(item, value);
      }
    },
    trouble: (now: Trouble | undefined) => {
      trouble = now;
    },
    miss: (account: string | undefined) => {
      missed = account;
    },
    /** Every read takes this long, and `secrets` waits for eight seconds. */
    slow: (ms: number, status = 0) => {
      slowMs = ms;
      statusMs = status;
    },
    /** A swap is saved, and answered like one refused before saving. */
    refuseLanded: () => {
      landsRefused = true;
    },
    /** The next swap runs out of time and is carried out this much later. */
    delaySwap: (ms: number) => {
      lateMs = ms;
    },
    /** The next looks at the vault itself fail, before any swap is sent. */
    failLooks: (times: number) => {
      lookFailures = times;
    },
    loseStatus: (gone = true) => {
      statusGone = gone;
    },
    /** No item can be read, whatever its worker says of the vault. */
    loseReads: (gone = true) => {
      readsGone = gone;
    },
  };
};
type Store = ReturnType<typeof countingStore>;

interface Reply {
  readonly status: number;
  /** Nothing was found against the record. The answer only was not made. */
  readonly unsure: boolean;
  readonly body: string;
}

const poster =
  (socket: string, key: string) =>
  async (
    body: { account: string; expected?: string; value?: string },
    headers: Record<string, string>
  ): Promise<Reply> => {
    const reply = Promise.withResolvers<Reply>();
    const req = request(
      {
        socketPath: socket,
        path: "/vault",
        method: "POST",
        headers: { authorization: `Bearer ${key}`, ...headers },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf-8");
        res.on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () => {
          reply.resolve({
            status: res.statusCode ?? 0,
            unsure: res.headers["x-pool-unsure"] !== undefined,
            body: text,
          });
        });
        res.on("error", reply.reject);
      }
    );
    req.on("error", reply.reject);
    req.end(JSON.stringify({ expected: "", value: "", ...body }));
    return await reply.promise;
  };

// What the proxy keeps of each slot between reads: the sealed record of its
// last probe, and the mark of the record readiness last found good.
const standInProxy = (
  accounts: readonly string[],
  metered: readonly string[],
  key: string,
  post: ReturnType<typeof poster>
) => {
  const mark = markWith(key);
  const held = new Map<string, string>();
  const found = new Map<string, string>();
  // Records whose access has ended, as only the proxy can tell.
  const over = new Set<string>();
  const markOf = (record: string | undefined) =>
    record === undefined ? undefined : mark(record);
  const read = async (
    account: string,
    known: string | undefined,
    ticket?: string
  ) =>
    await post(
      { account },
      {
        ...(known !== undefined && { "x-pool-known": known }),
        ...(ticket !== undefined && { "x-pool-probe": ticket }),
        ...(ticket !== undefined &&
          known !== undefined &&
          over.has(known) && { "x-pool-ended": "1" }),
      }
    );
  const probe = async (account: string) => {
    const have = held.get(account);
    const reply = await read(account, markOf(have));
    if (reply.status === 200) {
      held.set(account, reply.body);
    } else if (reply.status !== 204 && !reply.unsure) {
      held.delete(account);
    }
    return reply.status === 200 || reply.status === 204;
  };
  const change = async (
    account: string,
    value: string,
    headers: Record<string, string>
  ) =>
    await post(
      { account, expected: held.get(account) ?? "", value },
      { ...headers }
    );
  return {
    held,
    /** The access in the record it has of the account ends now. */
    end(account: string) {
      over.add(found.get(account) ?? "");
    },
    async ready(ticket: string) {
      const slots = await Promise.all(
        accounts.map(async (account) => {
          const reply = await read(account, found.get(account), ticket);
          if (reply.status === 200) {
            found.set(account, mark(reply.body));
          }
          if (metered.includes(account) && reply.status !== 429) {
            const own = await post(
              { account, value: "key" },
              { "x-pool-probe": ticket }
            );
            return [200, 429].includes(own.status);
          }
          return [200, 204, 429].includes(reply.status);
        })
      );
      return slots.every(Boolean);
    },
    /** One probe of every slot. Answers the accounts it can use. */
    async inventory() {
      const usable = await Promise.all(accounts.map(probe));
      return accounts.filter((_account, index) => usable[index] === true);
    },
    /** An admission, or one look of a live answer's watch. */
    async use(account: string) {
      const have = held.get(account);
      const reply = await read(account, markOf(have));
      return (
        reply.status === 204 || (reply.status === 200 && reply.body === have)
      );
    },
    forget(account: string) {
      held.delete(account);
      found.delete(account);
    },
    async claim(account: string, value: string) {
      const reply = await change(account, value, {
        "x-pool-operation": "refresh",
        "x-pool-step": "claim",
      });
      if (reply.status === 200) {
        held.set(account, value);
      }
      return reply;
    },
    async commit(account: string, value: string) {
      const reply = await change(account, value, {
        "x-pool-operation": "refresh",
        "x-pool-step": "commit",
      });
      if (reply.status === 200) {
        held.set(account, value);
        found.set(account, mark(value));
      }
      return reply;
    },
    async signIn(account: string, value: string) {
      // A sign-in starts from the record itself.
      const before = await read(account, undefined);
      if (before.status !== 200) {
        return before;
      }
      held.set(account, before.body);
      return await change(account, value, {
        "x-pool-operation": "account.sign_in",
      });
    },
  };
};

const directory = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync("/tmp/vault-count-")),
  (path) =>
    Effect.sync(() => {
      rmSync(path, { recursive: true, force: true });
    })
);

const wait = <A>(work: () => Promise<A>) =>
  Effect.promise(async () => await work());

/** One writer with its own proxy. A second one over the same store is its
 * replacement. The journal keeps each change's outcome. */
export const openWriter = (
  accounts: readonly string[],
  store: Store,
  metered: readonly string[] = [],
  waits = true
) =>
  Effect.gen(function* open() {
    const socket = `${yield* directory}/vault`;
    const key = randomBytes(32).toString("hex");
    const outcomes: string[] = [];
    const forsaken: string[] = [];
    const undecided = new Set<string>();
    let stopped = false;
    const blocked = new Set<string>();
    const signedOut = new Set<string>();
    const busy = new Set<string>();
    // Accounts whose live answers outlast the drain of a change.
    const streaming = new Set<string>();
    const states: StoreState[] = [];
    const audit: AccountAudit = {
      available: (account) => {
        if (busy.has(account)) {
          return Effect.fail(new AccountBusy());
        }
        return blocked.has(account)
          ? Effect.fail(new AccountBlocked())
          : Effect.succeed(
              signedOut.has(account) ? ("disconnected" as const) : undefined
            );
      },
      isAvailable: (account) =>
        Effect.succeed(!(blocked.has(account) || busy.has(account))),
      forsake: (row) =>
        Effect.sync(() => {
          // As the journal does, only a row still without an outcome.
          if (undecided.has(row)) {
            forsaken.push(row);
          }
        }),
      perform: (account, operation, swap, refresh) =>
        Effect.gen(function* journal() {
          if (streaming.has(account)) {
            return yield* new DrainTimeout();
          }
          const renewal = yield* RenewalRow;
          if (renewal) {
            // One open row for each account, as in the journal.
            renewal.id = account;
            undecided.add(account);
          }
          const outcome = yield* swap.pipe(
            Effect.catchCause(() => Effect.succeed("uncertain" as const))
          );
          outcomes.push(`${operation}:${outcome}`);
          if (refresh?.step !== "claim" || outcome !== "applied") {
            undecided.delete(account);
          }
          if (outcome === "uncertain") {
            blocked.add(account);
          }
          if (outcome !== "applied") {
            return yield* new AccountBlocked();
          }
        }),
    };
    const post = poster(socket, key);
    const proxy = standInProxy(accounts, metered, key, post);
    const vault = yield* serveVault({
      consumer: "pools",
      waits,
      run: (task) => task,
      stopping: () => stopped,
      onStore: (state) => {
        states.push(state);
      },
      ttlMs: 30_000,
      audit,
      check: Effect.void,
      holds: () => Effect.void,
      socket,
      key,
      accounts,
      serviceAccounts: metered,
      expectedBackend: "counted",
      readiness: async (_signal, ticket) => await proxy.ready(ticket),
    }).pipe(
      Effect.provide(
        testLayer({
          name: "pools",
          intercept: ({ functionId, payload }) =>
            store.answer({ functionId, payload }),
        })
      )
    );
    const ready = Effect.isSuccess(vault.verify);
    const inventory = wait(async () => await proxy.inventory());
    const use = (account: string) => wait(async () => await proxy.use(account));
    return {
      /** One plain read as sent, naming the record by its mark. */
      ask: (account: string, known?: string, headers = {}) =>
        wait(async () => {
          const { status, body } = await post(
            { account },
            {
              ...(known !== undefined && { "x-pool-known": known }),
              ...headers,
            }
          );
          return { status, body };
        }),
      /** Whether a refused plain read says that nothing is against the record. */
      unsure: (account: string, known: string) =>
        wait(async () => {
          const reply = await post({ account }, { "x-pool-known": known });
          return reply.unsure;
        }),
      mark: markWith(key),
      blocked,
      signedOut,
      /** A sign-out whose record the store does not clear yet. */
      signOut: (account: string) => {
        blocked.add(account);
        proxy.forget(account);
      },
      busy,
      streaming,
      claim: (account: string, value = sealed()) =>
        wait(async () => await proxy.claim(account, value)),
      commit: (account: string, value: string) =>
        wait(async () => await proxy.commit(account, value)),
      /** The access in the account's record ends, as the proxy sees it. */
      end: (account: string) => {
        proxy.end(account);
      },
      held: proxy.held,
      inventory,
      outcomes,
      /** The writer is asked to stop, as before a planned replacement. */
      stop: () => {
        stopped = true;
      },
      /** Accounts whose renewal the writer gave up on. */
      forsaken,
      ready,
      /** What a readiness check fails for: its store alone, or anything else. */
      cause: vault.verify.pipe(
        Effect.match({
          onFailure: (failure) =>
            failure instanceof StoreAway ? "store" : "other",
          onSuccess: () => "none",
        })
      ),
      renew: (account: string) =>
        wait(async () => {
          const claimed = await proxy.claim(account, sealed());
          return claimed.status === 200
            ? await proxy.commit(account, sealed())
            : claimed;
        }),
      // The team runtime's reads for one request, as measured on it: two
      // readiness checks, two inventories, and the proxy's own admission.
      request: (account: string) =>
        Effect.gen(function* oneRequest() {
          const first = yield* ready;
          yield* inventory;
          const second = yield* ready;
          yield* inventory;
          return first && second && (yield* use(account));
        }),
      signIn: (account: string, value = sealed()) =>
        wait(async () => await proxy.signIn(account, value)),
      states,
      use,
    };
  });

export const accountsNamed = (count: number) =>
  Array.from({ length: count }, (_none, index) => `account-${index + 1}`);
export const pass = (ms: number) => TestClock.adjust(ms);
export const run = async <A, E>(program: Effect.Effect<A, E>) =>
  await Effect.runPromise(program);
