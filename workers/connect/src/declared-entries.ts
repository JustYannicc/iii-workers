// Services whoever runs the engine declares (CONNECT_DESCRIPTIONS_FILE), for a worker that never
// registers with connect itself: a stock worker such as iii's slack, or a credential no worker on
// the engine reads at all. The file is read once, at start, and judged here; no function writes
// it and no worker can add to it. Each entry's description then goes through the very path
// connect::services::register takes (declared.ts), as if its owner had registered it.
//
// What an entry is judged on here is only what a registration cannot judge: the entry's shape,
// one entry per id, and where a copy of its credential goes. A copy is `store_as` beside the
// description, or the description's own `deliver`: the two say the same thing, and the
// declaration stands in for the person's Allow a worker's proposal waits for. Either is read by
// connect and by nobody else (readers []) or by connect and the entry's owner alone. A third,
// `deliver_on_allow`, names a copy for the owner alone that waits for the person's Allow anyway
// (declared-allows.ts): until they allow it for an account, nothing of that account is copied.
import { readFileSync } from "node:fs";
import path from "node:path";

import { Context, Effect, Option, Schema } from "effect";

import { isOwnFunction, isPeoplePath } from "./acts-as.ts";
import { isLoopbackHttp, publicAddress } from "./addresses.ts";
import { DeclaredEntry, isGitHubCli, ServiceId } from "./contracts.ts";
import type { DeclaredReason, Service } from "./contracts.ts";
import { overlap, patternOf, reserved } from "./declared-names.ts";
import type { NamePattern } from "./declared-names.ts";
import { whyNotOAuth } from "./mcp-oauth.ts";
import { collection } from "./records.ts";
import { IMPORT_PREFIX } from "./secret-names.ts";
import { addressesOf } from "./sites.ts";
import { keyName, secretRef } from "./token-store.ts";

/** Where a declared entry's copy is kept, and who besides connect reads it. */
export interface Handover {
  /** The secret's name; {ACCOUNT} or {PLACE} in it makes one per account of the suite. */
  readonly secret: string;
  /** Nobody, or exactly the entry's owner. */
  readonly readers: readonly string[];
  /** Whose credential it is, when the description's deliver names an account. */
  readonly account?: string;
  /**
   * deliver_on_allow: written only once the person allows it for that account on the Allow page,
   * and the service is used only through that copy.
   */
  readonly onAllow?: true;
}

/** One entry of the file, as judged at start. */
export interface Judged {
  /** Its place in the file, from 0. */
  readonly index: number;
  readonly id: string | null;
  readonly owner: string | null;
  /** The entry, when it could be read as one. */
  readonly entry?: DeclaredEntry;
  /** Where its copy goes, when it keeps one. */
  readonly handover?: Handover;
  /** Why it is not taken, when this judge refused it. */
  readonly reason?: DeclaredReason;
}

/** What registering an entry's description came to. */
export interface Outcome {
  readonly reason?: DeclaredReason;
  /** For description_refused: the id of connect's phrase that says why. */
  readonly phrase?: string;
}

export interface Declarations {
  readonly file: "unset" | "read" | "unreadable";
  /** Stored descriptions no longer offered on a worker's name alone. */
  readonly retired?: readonly string[];
  /**
   * CONNECT_DECLARED_LOOPBACK: a declared service may be reached over plain HTTP on this machine
   * (127.0.0.1, localhost), for tests and a scratch engine. Never any other near address.
   */
  readonly loopback: boolean;
  readonly entries: readonly Judged[];
  /** What each entry's registration came to, by its index; none until connect has registered it. */
  readonly outcomes: Map<number, Outcome>;
  /** Declared ids a worker registered, before the declaration or since: the declaration won. */
  readonly workerRefused: Set<string>;
  /** Services workers registered into a suite a declaration closed, by the declared id that closed it. */
  readonly suiteRefused: Map<string, Set<string>>;
}

/** No file named: nothing is declared. */
export const NOTHING_DECLARED: Declarations = {
  entries: [],
  file: "unset",
  loopback: false,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
};

const ACCOUNT = "{ACCOUNT}";
/** In a copy's name: the number connect gave the account, whatever it is called. */
export const PLACE = "{PLACE}";

/** Whether a name makes one copy per account of the suite. */
const isPerAccount = (secret: string) =>
  secret.includes(ACCOUNT) || secret.includes(PLACE);

const File = Schema.Struct({
  retired: Schema.optionalKey(Schema.Array(ServiceId)),
  services: Schema.Array(Schema.Unknown),
});
const decodeFile = Schema.decodeUnknownOption(File);
const decodeEntry = Schema.decodeUnknownOption(DeclaredEntry);

/** What the status can still say of an entry that could not be read: its owner and its id. */
const Named = Schema.Struct({
  description: Schema.optionalKey(
    Schema.Struct({ id: Schema.optionalKey(Schema.String) })
  ),
  owner: Schema.optionalKey(Schema.String),
});
const decodeNamed = Schema.decodeUnknownOption(Named);

/** A name that is there, or null. */
const given = (text: string | undefined): string | null =>
  text === undefined || text === "" ? null : text;

/** Where an entry's copy goes: store_as, deliver_on_allow, else its description's deliver. */
const handoverOf = (entry: DeclaredEntry): Handover | undefined => {
  if (entry.store_as !== undefined) {
    return entry.store_as;
  }
  const onAllow = entry.deliver_on_allow;
  if (onAllow !== undefined) {
    return { onAllow: true, readers: [onAllow.reader], secret: onAllow.secret };
  }
  const { deliver } = entry.description;
  if (deliver === undefined) {
    return undefined;
  }
  return deliver.account === undefined
    ? { readers: [deliver.worker], secret: deliver.secret }
    : {
        account: deliver.account,
        readers: [deliver.worker],
        secret: deliver.secret,
      };
};

/** The same names a copy may never take: one connect keeps for itself, or an import's. */
const ownName = (secret: string) =>
  keyName(secretRef(secret)) === undefined || secret.startsWith(IMPORT_PREFIX);

/** Why a deliver_on_allow entry cannot be taken: one reader, its owner, and no other copy. */
const whyNotOnAllow = (entry: DeclaredEntry): DeclaredReason | undefined => {
  const onAllow = entry.deliver_on_allow;
  if (onAllow === undefined) {
    return undefined;
  }
  if (entry.store_as !== undefined || entry.description.deliver !== undefined) {
    return "on_allow_with_copy";
  }
  if (onAllow.reader !== entry.owner) {
    return "on_allow_reader_not_owner";
  }
  // A key given once keeps no account, so there is nobody to allow it for.
  if (entry.kind === "one_time") {
    return "on_allow_one_time";
  }
  return ownName(onAllow.secret) ? "store_as_name" : undefined;
};

/** Why an entry's copy cannot be kept as declared, if it cannot. */
const whyNotHandover = (entry: DeclaredEntry): DeclaredReason | undefined => {
  const { auth, deliver } = entry.description;
  const onAllow = whyNotOnAllow(entry);
  if (onAllow !== undefined) {
    return onAllow;
  }
  if (entry.store_as !== undefined && deliver !== undefined) {
    return "store_as_and_deliver";
  }
  if (deliver !== undefined && deliver.worker !== entry.owner) {
    return "deliver_not_owner";
  }
  // Only a sign-in that begins on connect's page in the console (an OAuth sign-in) or a key given
  // there keeps a copy: a sign-in by code, as a device, a client's own token or a session another
  // worker keeps could connect an account, and so write a copy, from somewhere else.
  const copied =
    entry.store_as !== undefined ||
    deliver !== undefined ||
    entry.deliver_on_allow !== undefined;
  if (copied && auth.type !== "oauth2" && auth.type !== "api_key") {
    return "store_as_auth";
  }
  const { store_as: storeAs } = entry;
  if (storeAs === undefined) {
    return undefined;
  }
  const { readers } = storeAs;
  if (
    readers.length > 1 ||
    (readers.length === 1 && readers[0] !== entry.owner)
  ) {
    return "readers_not_owner";
  }
  return ownName(storeAs.secret) ? "store_as_name" : undefined;
};

/** Why a one_time entry cannot be taken: a key, with a copy, no account and so no check. */
const whyNotOneTime = (
  entry: DeclaredEntry,
  handover: Handover | undefined
): DeclaredReason | undefined => {
  if (entry.kind !== "one_time") {
    return undefined;
  }
  if (entry.description.auth.type !== "api_key") {
    return "one_time_not_key";
  }
  if (handover === undefined) {
    return "one_time_without_store_as";
  }
  if (entry.description.identity !== undefined) {
    return "one_time_identity";
  }
  return isPerAccount(handover.secret) ? "one_time_per_account" : undefined;
};

/**
 * Why an entry cannot take over a key kept before: only one key under one name can be, and only
 * where something tells a key of this service from any other.
 */
const whyNotTakesKept = (entry: DeclaredEntry): DeclaredReason | undefined => {
  if (entry.takes_kept !== true) {
    return undefined;
  }
  const { api, auth, identity } = entry.description;
  const told =
    entry.value !== undefined ||
    identity !== undefined ||
    api.check !== undefined;
  return entry.kind !== "one_time" &&
    auth.type === "api_key" &&
    entry.store_as !== undefined &&
    !isPerAccount(entry.store_as.secret) &&
    told
    ? undefined
    : "takes_kept_unfit";
};

/**
 * Why connect cannot ask an entry's worker who it acts as: only the worker's own function is called,
 * an account is told by its identity, and a copy the worker does not read is one it cannot use.
 */
const whyNotActsAs = (
  { acts_as: actsAs, description, owner }: DeclaredEntry,
  handover: Handover | undefined
): DeclaredReason | undefined => {
  if (actsAs === undefined) {
    return undefined;
  }
  if (!isOwnFunction(owner, actsAs.read)) {
    return "acts_as_not_owner";
  }
  if (!isPeoplePath(actsAs.people)) {
    return "acts_as_path";
  }
  if (description.identity === undefined) {
    return "acts_as_without_identity";
  }
  return handover?.readers.includes(owner) === true
    ? undefined
    : "acts_as_without_copy";
};

/** The worker that keeps an MCP server's accounts as entries of its own. */
export const MCP_CLIENT = "mcp-client";

/**
 * Why an MCP server whose accounts are mcp-client entries cannot be declared as given: it belongs
 * to mcp-client, which keeps its sessions and requires a fixed OAuth entry. A copy
 * (store_as, deliver, deliver_on_allow) is refused for these entries.
 */
const whyNotMcpClient = ({
  description,
  owner,
}: DeclaredEntry): DeclaredReason | undefined => {
  const { auth } = description;
  if (auth.type !== "mcp_client") {
    return undefined;
  }
  if (owner !== MCP_CLIENT) {
    return "mcp_client_owner";
  }
  return whyNotOAuth(auth);
};

/** Every address a declared description names that connect would send to. */
const declaredAddresses = (service: Service): readonly string[] => {
  const { auth } = service;
  const pin =
    auth.type === "pin"
      ? [
          auth.link.replaceAll(
            /\{(?<name>code|client|product|return)\}/gu,
            "x"
          ),
          ...(auth.origin === undefined ? [] : [auth.origin]),
        ]
      : [];
  return [
    ...addressesOf(service),
    ...(auth.type === "mcp" ? (auth.sign_in_origins ?? []) : []),
    ...(service.api.media_origins ?? []),
    ...(service.api.tools === undefined ? [] : [service.api.tools.url]),
    ...(auth.type === "mcp_client"
      ? [auth.url, ...(auth.sign_in_origins ?? [])]
      : []),
    ...pin,
  ];
};

/** GitHub's API and its site, the only places a sign-in made with gh may be sent to. */
const GITHUB_API = "https://api.github.com";
const GITHUB_SITE = "https://github.com";

/** Why a service signed in to with gh cannot be declared as given: it is GitHub's and no other's. */
const whyNotGitHubCli = (
  { description }: DeclaredEntry,
  loopback: boolean
): DeclaredReason | undefined => {
  if (!isGitHubCli(description)) {
    return undefined;
  }
  const addresses = declaredAddresses(description);
  const { api, auth } = description;
  // Every address: the token goes to whichever answers who signed in, too.
  const atGitHub =
    new URL(api.base_url).origin === GITHUB_API &&
    auth.issuer === GITHUB_SITE &&
    addresses.every((address) =>
      [GITHUB_API, GITHUB_SITE].includes(new URL(address).origin)
    );
  return atGitHub || (loopback && addresses.every(isLoopbackHttp))
    ? undefined
    : "github_cli_address";
};

/**
 * Why a declared description's addresses cannot be taken: each must be HTTPS to a host on the
 * internet (plain HTTP to this machine only with `loopback`), and none may be chosen later, by an
 * account's own site or an origin a service's answer lists, where no judge can see it now.
 */
const whyNotAddresses = (
  { description }: DeclaredEntry,
  loopback: boolean
): DeclaredReason | undefined => {
  if (
    description.site !== undefined ||
    description.api.discovered !== undefined
  ) {
    return "address_chosen_later";
  }
  return declaredAddresses(description).every((address) =>
    publicAddress(address, loopback)
  )
    ? undefined
    : "address_not_public";
};

/**
 * Why a copy's name cannot be taken: it could begin like a name connect keeps for itself, or be a
 * name an entry taken before it could make (declared-names.ts says when).
 */
const whyNotName = (
  handover: Handover | undefined,
  taken: readonly NamePattern[]
): DeclaredReason | undefined => {
  if (handover === undefined) {
    return undefined;
  }
  const pattern = patternOf(handover.secret);
  if (reserved(pattern)) {
    return "name_reserved";
  }
  return taken.some((other) => overlap(pattern, other))
    ? "name_overlaps"
    : undefined;
};

/**
 * Each entry of the file judged on its own, an id given twice refused after its first. `loopback`
 * is CONNECT_DECLARED_LOOPBACK.
 */
export const judge = (
  services: readonly unknown[],
  loopback = false
): readonly Judged[] => {
  const seen = new Set<string>();
  // The names of the entries taken so far: a later entry whose name could be one of them is not.
  const names: NamePattern[] = [];
  return services.map((raw, index): Judged => {
    const decoded = decodeEntry(raw);
    if (Option.isNone(decoded)) {
      const named = Option.getOrUndefined(decodeNamed(raw));
      return {
        id: given(named?.description?.id),
        index,
        owner: given(named?.owner),
        reason: "entry_unreadable",
      };
    }
    const entry = decoded.value;
    const base = { entry, id: entry.description.id, index, owner: entry.owner };
    if (seen.has(entry.description.id)) {
      return { ...base, reason: "id_twice" };
    }
    seen.add(entry.description.id);
    const handover = handoverOf(entry);
    const reason =
      whyNotMcpClient(entry) ??
      whyNotHandover(entry) ??
      whyNotOneTime(entry, handover) ??
      whyNotTakesKept(entry) ??
      whyNotActsAs(entry, handover) ??
      whyNotAddresses(entry, loopback) ??
      whyNotGitHubCli(entry, loopback) ??
      whyNotName(handover, names);
    if (reason !== undefined) {
      return { ...base, reason };
    }
    if (handover === undefined) {
      return base;
    }
    names.push(patternOf(handover.secret));
    return { ...base, handover };
  });
};

/**
 * The declarations as the environment names them: CONNECT_DESCRIPTIONS_FILE, a path relative to
 * connect's working directory or absolute, read now. A file that cannot be read, or is not
 * `{ "services": [...] }`, declares nothing.
 */
export const loadDeclarations = (
  env: Readonly<Record<string, string | undefined>>,
  cwd: string = process.cwd()
): Declarations => {
  const named = (env.CONNECT_DESCRIPTIONS_FILE ?? "").trim();
  if (named === "") {
    return NOTHING_DECLARED;
  }
  const loopback = (env.CONNECT_DECLARED_LOOPBACK ?? "").trim() === "1";
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path.resolve(cwd, named), "utf-8"));
  } catch {
    parsed = undefined;
  }
  const file = decodeFile(parsed);
  return {
    entries: Option.isSome(file) ? judge(file.value.services, loopback) : [],
    file: Option.isSome(file) ? "read" : "unreadable",
    loopback,
    outcomes: new Map(),
    retired: Option.isSome(file) ? (file.value.retired ?? []) : [],
    suiteRefused: new Map(),
    workerRefused: new Set(),
  };
};

/** The declarations connect read at start. Nothing is declared unless index.ts provides them. */
export const Declared = Context.Reference<Declarations>("connect/Declared", {
  defaultValue: () => NOTHING_DECLARED,
});

/**
 * Whether the registration running now is a declaration's, made by connect itself at start: only
 * then may a declared id be written.
 */
export const Declaring = Context.Reference<boolean>("connect/Declaring", {
  defaultValue: () => false,
});

/**
 * Whether the file names this id at all, its entry taken or refused: no worker registers an id the
 * file names, whatever became of its entry.
 */
export const inFile = Effect.fn("connect.inFile")(function* inFile(id: string) {
  const { entries } = yield* Declared;
  return entries.some((judged) => judged.id === id);
});

/**
 * The copy names of every entry connect registered, with the entry's id: a delivery a person
 * allows later is refused at a name one of them could be. An entry refused, at start too, holds no
 * name: a delivery already there keeps it.
 */
export const declaredNames = Effect.fn("connect.declaredNames")(
  function* declaredNames() {
    const { entries, outcomes } = yield* Declared;
    return entries.flatMap((judged) =>
      judged.reason === undefined &&
      judged.handover !== undefined &&
      judged.id !== null &&
      outcomes.has(judged.index) &&
      outcomes.get(judged.index)?.reason === undefined
        ? [{ id: judged.id, pattern: patternOf(judged.handover.secret) }]
        : []
    );
  }
);

/** The owners declarations set, by service id: what connect remembers a file named. */
export const declaredOwners = collection(
  "connect.declared-owners",
  Schema.Struct({
    service: Schema.String,
    worker: Schema.String,
    /**
     * The declaration kept its copy only on the person's Allow (deliver_on_allow): its accounts are
     * used only through that copy. Remember the suite even while the file is unreadable.
     */
    copy_only: Schema.optionalKey(Schema.String),
  })
);

/**
 * Whether the file read at start can say what it declares: only a file that read cleanly. Until
 * one does, nothing a declaration took before is given back, nor anything of it deleted.
 */
export const fileReadable = Effect.fn("connect.fileReadable")(
  function* fileReadable() {
    return (yield* Declared).file === "read";
  }
);

/** Whether a declaration took this id before, as connect remembers it. */
export const wasDeclared = Effect.fn("connect.wasDeclared")(
  function* wasDeclared(id: string) {
    return Option.isSome(yield* declaredOwners.get(id));
  }
);

/**
 * Whether no worker may register this id: the file names it, its entry taken or refused; or a
 * declaration took it before and no readable file has said otherwise since.
 */
export const closedToWorkers = Effect.fn("connect.closedToWorkers")(
  function* closedToWorkers(id: string) {
    if (yield* inFile(id)) {
      return true;
    }
    return !(yield* fileReadable()) && (yield* wasDeclared(id));
  }
);

/**
 * Whether a service's row is a declared one connect cannot keep current now: the file names it
 * but its entry was refused, or a declaration took it before and the file did not read.
 */
export const heldBack = Effect.fn("connect.heldBack")(function* heldBack(
  id: string
) {
  if ((yield* acceptedFor(id)) !== undefined) {
    return false;
  }
  return yield* closedToWorkers(id);
});

/** An entry this judge took: read, one per id, its copy as the rules want. */
export type Taken = Judged & {
  readonly entry: DeclaredEntry;
  readonly id: string;
  readonly owner: string;
};

const wellFormed = (judged: Judged): judged is Taken =>
  judged.entry !== undefined && judged.reason === undefined;

/**
 * The entry that declares this id, when this judge took it: the id is its owner's for good, and no
 * worker's registration of it is taken, whether or not its description was.
 */
export const declaredFor = Effect.fn("connect.declaredFor")(
  function* declaredFor(id: string) {
    const { entries } = yield* Declared;
    return entries.find(
      (judged): judged is Taken => wellFormed(judged) && judged.id === id
    );
  }
);

/** The entry that declares this id, once connect has registered its description. */
export const acceptedFor = Effect.fn("connect.acceptedFor")(
  function* acceptedFor(id: string) {
    const declarations = yield* Declared;
    const judged = yield* declaredFor(id);
    if (judged === undefined) {
      return;
    }
    const outcome = declarations.outcomes.get(judged.index);
    return outcome !== undefined && outcome.reason === undefined
      ? judged
      : undefined;
  }
);

/** Every entry connect has registered, with where its copy goes. */
export const acceptedEntries = Effect.fn("connect.acceptedEntries")(
  function* acceptedEntries() {
    const declarations = yield* Declared;
    return declarations.entries.filter(
      (judged): judged is Taken =>
        wellFormed(judged) &&
        declarations.outcomes.has(judged.index) &&
        declarations.outcomes.get(judged.index)?.reason === undefined
    );
  }
);

/** Says that a worker registered a declared id, which the declaration won. */
export const workerRefused = Effect.fn("connect.workerRefused")(
  function* markWorkerRefused(id: string) {
    const declarations = yield* Declared;
    yield* Effect.sync(() => declarations.workerRefused.add(id));
  }
);

/** Says that a worker registered a service into a suite the declaration `by` closed. */
export const suiteRefused = Effect.fn("connect.suiteRefused")(
  function* markSuiteRefused(by: string, id: string) {
    const { suiteRefused: refused } = yield* Declared;
    yield* Effect.sync(() => {
      const ids = refused.get(by) ?? new Set<string>();
      ids.add(id);
      refused.set(by, ids);
    });
  }
);

/** Whether a copy is one per account of the suite. */
export const perAccountCopy = (handover: Handover) =>
  isPerAccount(handover.secret);

/** The accepted entry of this id, when its copy waits for the person's Allow (deliver_on_allow). */
export const onAllowFor = Effect.fn("connect.onAllowFor")(function* onAllowFor(
  id: string
) {
  const judged = yield* acceptedFor(id);
  return judged?.handover?.onAllow === true
    ? { ...judged, handover: judged.handover }
    : undefined;
});
