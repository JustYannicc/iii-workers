// Before an add or a new sign-in, compare the declaration, the operator's current template,
// mcp-client's saved entry and our record. Only a stale entry can change, on the same server.
import { isDeepStrictEqual } from "node:util";

import { Effect, Option, Struct } from "effect";

import { now } from "./accounts.ts";
import type { McpEntry } from "./callees.ts";
import { entryOf, findManaged, mcpAccounts } from "./mcp-account-records.ts";
import type {
  KeptMcpAccountRecord,
  McpService,
} from "./mcp-account-records.ts";
import {
  managedSnapshot,
  refused,
  serversList,
  validated,
} from "./mcp-client-calls.ts";
import type { Managed } from "./mcp-client-calls.ts";
import { templateProblem } from "./mcp-oauth.ts";

type Entry = typeof McpEntry.Type;

const current = Effect.fn("connect.mcpCurrent")(function* current(
  service: string,
  server: string,
  entry: Entry
) {
  const { servers, templates } = yield* managedSnapshot;
  const problem = templateProblem(service, entry, templates);
  if (problem !== undefined) {
    return yield* refused(problem);
  }
  const mine = findManaged(servers, server);
  if (mine?.conflict === true) {
    return yield* refused("set_up_by_hand");
  }
  if (
    mine !== undefined &&
    (templates === undefined) !== (mine.stale === undefined)
  ) {
    return yield* refused("changed");
  }
  return mine;
});

/** A restart can find the old saved entry, or a successful put before the local write. */
const matchesSavedEntry = (
  record: KeptMcpAccountRecord | undefined,
  mine: Managed | undefined,
  entry: Entry,
  fingerprint: string
) => {
  const currentOrAbsent =
    mine === undefined ||
    (mine.stale !== true && mine.fingerprint === fingerprint);
  if (record === undefined) {
    return currentOrAbsent;
  }
  const sameAuth = isDeepStrictEqual(
    record.auth ?? { type: "oauth" },
    entry.auth
  );
  if (record.fingerprint === fingerprint) {
    return sameAuth && currentOrAbsent;
  }
  if (
    mine?.stale === undefined ||
    sameAuth ||
    entry.auth.scopes === undefined
  ) {
    return false;
  }
  return mine.fingerprint === (mine.stale ? record.fingerprint : fingerprint);
};

/** What a sign-in starts for: a new account, one whose adding stopped, or one added before. */
export type Starting = "new" | "resume" | "again";

/** Connect's record of the account a sign-in starts for: none for a new one, which has to be free. */
const recordToStart = Effect.fn("connect.mcpRecordToStart")(
  function* recordToStart(service: McpService, server: string, how: Starting) {
    const saved = yield* mcpAccounts.read(server);
    // A new account never lands on one that is there, whose sign-in may be under way elsewhere.
    if (how === "new" && saved._tag !== "absent") {
      return yield* refused("label_taken");
    }
    if (saved._tag === "unreadable") {
      return yield* refused("cant_check");
    }
    const record = saved._tag === "present" ? saved.value : undefined;
    if (
      record !== undefined &&
      (record.service !== service.id ||
        record.url !== service.auth.url ||
        record.server !== server)
    ) {
      return yield* refused("changed");
    }
    return record;
  }
);

export const prepareSignIn = Effect.fn("connect.mcpPrepareSignIn")(
  function* prepareSignIn(service: McpService, server: string, how: Starting) {
    const entry = entryOf(service);
    const record = yield* recordToStart(service, server, how);
    const listed = yield* serversList;
    const mine = yield* current(service.id, server, entry);
    if (mine === undefined && listed.has(server)) {
      return yield* refused("set_up_by_hand");
    }
    if (how === "new" && mine !== undefined) {
      return yield* refused("label_taken");
    }
    if (how === "again" && mine === undefined) {
      return yield* refused("not_connects");
    }
    if (
      how === "resume" &&
      mine !== undefined &&
      listed.get(server) === "ready" &&
      mine.stale !== true
    ) {
      return yield* refused("label_taken");
    }
    const fingerprint = yield* validated(server, entry);
    if (!matchesSavedEntry(record, mine, entry, fingerprint)) {
      return yield* refused("changed");
    }
    return {
      entry,
      fingerprint,
      record,
      write:
        how !== "again" ||
        record === undefined ||
        record.fingerprint !== fingerprint ||
        listed.get(server) === "unapproved",
    };
  }
);

/** Whether a record is still the one read before. A rename meanwhile is no change to the sign-in. */
const sameButTitle = (
  saved: KeptMcpAccountRecord,
  before: KeptMcpAccountRecord
) =>
  isDeepStrictEqual(
    Struct.omit(saved, ["title"]),
    Struct.omit(before, ["title"])
  );

type Prepared = Effect.Success<ReturnType<typeof prepareSignIn>>;

/**
 * Remember the checked replacement before put. If another template change interrupts
 * recovery, Remove can still identify the entry without accepting an unknown fingerprint.
 */
export const markReplacement = Effect.fn("connect.mcpMarkReplacement")(
  function* markReplacement(prepared: Prepared) {
    const { record, fingerprint } = prepared;
    if (
      record === undefined ||
      record.fingerprint === fingerprint ||
      record.pending_fingerprint === fingerprint
    ) {
      return prepared;
    }
    const marked = yield* mcpAccounts.modify(record.server, (saved) =>
      sameButTitle(saved, record)
        ? Option.some({ ...saved, pending_fingerprint: fingerprint })
        : Option.none()
    );
    if (Option.isNone(marked)) {
      return yield* refused("changed");
    }
    return { ...prepared, record: marked.value.after };
  }
);

/**
 * Never carry the old sign-in's state onto a replacement or overwrite a concurrent change. Only the
 * name the person gave the account outlives it.
 */
export const keepAccount = Effect.fn("connect.mcpKeepAccount")(
  function* keepAccount(
    service: string,
    label: string,
    server: string,
    prepared: Prepared
  ) {
    const { entry, fingerprint, record } = prepared;
    const kept = yield* current(service, server, entry);
    if (kept?.fingerprint !== fingerprint || kept.stale === true) {
      return yield* refused("changed");
    }
    const wanted = {
      auth: entry.auth,
      fingerprint,
      label,
      server,
      service,
      url: entry.url,
      written_at: yield* now,
    };
    if (record === undefined && (yield* mcpAccounts.create(server, wanted))) {
      return wanted;
    }
    if (record !== undefined && record.fingerprint !== fingerprint) {
      const written = yield* mcpAccounts.modify(server, (saved) =>
        sameButTitle(saved, record)
          ? Option.some(
              saved.title === undefined
                ? wanted
                : { ...wanted, title: saved.title }
            )
          : Option.none()
      );
      if (Option.isSome(written)) {
        return written.value.after;
      }
    }
    const saved = Option.getOrUndefined(yield* mcpAccounts.get(server));
    if (
      saved?.service !== service ||
      saved.url !== entry.url ||
      saved.fingerprint !== fingerprint ||
      saved.server !== server
    ) {
      return yield* refused("changed");
    }
    return saved;
  }
);
