// A function whose answer carries a credential (a token, a key, a password, a code that signs
// someone in) never reaches an agent: an agent's turn, and its model provider, would hold it. Such
// a function says so on its contract (`returnsCredential`), and that mark holds it to agent-guard's
// default deny list, to a `!` rule in its worker's iii-permissions.yaml, and to a worker that keeps
// payloads off traces. An answer field named like a credential needs the mark, unless
// scripts/credential-allow.json says why it is not one; that list only shrinks.
import { execFileSync } from "node:child_process";

import { Option, Schema } from "effect";

import { matchesGlob } from "../workers/agent-guard/src/globs.ts";
import { isOwnId } from "./stock-workers.ts";
import { helperFirst, optOutReason } from "./trace-payloads.ts";

export const ALLOW_FILE = "scripts/credential-allow.json";

/** Answer fields by function id, each with why it is no credential. */
const AllowedFile = Schema.Record(
  Schema.String,
  Schema.Record(Schema.String, Schema.NonEmptyString)
);
export type Allowed = typeof AllowedFile.Type;

/** The parts of a JSON Schema node the rule reads; the rest is left out when it is decoded. */
export interface JsonNode {
  readonly type?: string | readonly string[] | undefined;
  readonly pattern?: string | undefined;
  readonly description?: string | undefined;
  readonly properties?: Readonly<Record<string, JsonNode>> | undefined;
  readonly items?: JsonNode | undefined;
  readonly anyOf?: readonly JsonNode[] | undefined;
  readonly oneOf?: readonly JsonNode[] | undefined;
  readonly allOf?: readonly JsonNode[] | undefined;
  readonly $defs?: Readonly<Record<string, JsonNode>> | undefined;
}
const Node = Schema.suspend((): Schema.Codec<JsonNode> => NodeSchema);
const NodeSchema: Schema.Codec<JsonNode> = Schema.Struct({
  $defs: Schema.optionalKey(Schema.Record(Schema.String, Node)),
  allOf: Schema.optionalKey(Schema.Array(Node)),
  anyOf: Schema.optionalKey(Schema.Array(Node)),
  description: Schema.optionalKey(Schema.String),
  items: Schema.optionalKey(Node),
  oneOf: Schema.optionalKey(Schema.Array(Node)),
  pattern: Schema.optionalKey(Schema.String),
  properties: Schema.optionalKey(Schema.Record(Schema.String, Node)),
  type: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
});
/** A contract's answer as `jsonFormat` gives it, read as the rule reads it. */
export const answerSchema = Schema.decodeUnknownSync(NodeSchema);

/** A field name with its case and separators gone: `nextPageToken` and `next_page_token` alike. */
const normal = (name: string) =>
  name.toLowerCase().replaceAll(/[^a-z0-9]/gu, "");

// Where a list goes on: named like a token, and no credential.
const CURSORS = new Set([
  "continuationtoken",
  "cursor",
  "newstartpagetoken",
  "nextcursor",
  "nextpagetoken",
  "nextsynctoken",
  "pagetoken",
  "startpagetoken",
  "synctoken",
]);

const CREDENTIAL_NAMES = new Set([
  "accesskey",
  "accesstoken",
  "apikey",
  "authorization",
  "bearer",
  "clientsecret",
  "cookie",
  "idtoken",
  "jwt",
  "password",
  "privatekey",
  "refreshtoken",
  "secret",
  "secretkey",
  "sessiontoken",
  "token",
]);

const CREDENTIAL_ENDINGS = [
  "token",
  "secret",
  "password",
  "privatekey",
  "apikey",
  "accesskey",
  "secretkey",
];

const saysCredential = (node: JsonNode) =>
  /\bcredential/iu.test(node.description ?? "");

/**
 * A secret by reference, `secret://NAME`: where a credential is kept, never its value. Only what
 * proves it counts: a pattern that anchors the value to `secret://` (connect's SecretReference),
 * or a description saying the value is one. A description that only mentions `secret://` ("the
 * token; keep it as secret://NAME") proves nothing.
 */
const isReference = (node: JsonNode) =>
  (node.pattern ?? "").startsWith("^secret:") ||
  /^(?:secret:\/\/|an? secret:\/\/ reference)/iu.test(node.description ?? "");

/** Why a field of this name, and this schema, is a credential; undefined when it is not one. */
export const credentialName = (
  name: string,
  node: JsonNode
): string | undefined => {
  const key = normal(name);
  if (CURSORS.has(key) || isReference(node)) {
    return undefined;
  }
  if (
    CREDENTIAL_NAMES.has(key) ||
    key.startsWith("credential") ||
    CREDENTIAL_ENDINGS.some((ending) => key.endsWith(ending))
  ) {
    return "named like a credential";
  }
  // `idempotency_key`, `public_key`, a map's `key`: a credential only when it says so.
  if (key.endsWith("key") && saysCredential(node)) {
    return "a key its description calls a credential";
  }
  if (saysCredential(node)) {
    return "described as a credential";
  }
  return undefined;
};

const branches = (node: JsonNode): readonly JsonNode[] => [
  ...(node.anyOf ?? []),
  ...(node.oneOf ?? []),
  ...(node.allOf ?? []),
];

/** Whether a node admits a string, itself or as the items of an array. */
const admitsString = (node: JsonNode): boolean =>
  node.type === "string" ||
  (Array.isArray(node.type) && node.type.includes("string")) ||
  [...branches(node), ...(node.items === undefined ? [] : [node.items])].some(
    admitsString
  );

/** Every field of an answer named or described like a credential, by its path. */
export const credentialFields = (
  schema: JsonNode
): { readonly path: string; readonly why: string }[] => {
  const found = new Map<string, string>();
  const walk = (node: JsonNode, at: string): void => {
    for (const [name, field] of Object.entries(node.properties ?? {})) {
      const where = at === "" ? name : `${at}.${name}`;
      const why = credentialName(name, field);
      if (why !== undefined && admitsString(field) && !found.has(where)) {
        found.set(where, why);
      }
      walk(field, where);
    }
    for (const each of branches(node)) {
      walk(each, at);
    }
    if (node.items !== undefined) {
      walk(node.items, at);
    }
    for (const definition of Object.values(node.$defs ?? {})) {
      walk(definition, "");
    }
  };
  walk(schema, "");
  return [...found].map(([path, why]) => ({ path, why }));
};

/** The functions a `!` rule of an iii-permissions.yaml denies, as written. */
const deniedIn = (permissions: string): string[] =>
  [
    ...permissions.matchAll(
      /^\s*-\s*["']?!(?<id>[^"'\s#]+)["']?\s*(?:#.*)?$/gmu
    ),
  ].map((match) => match.groups?.id ?? "");

export interface CredentialContract {
  readonly id: string;
  readonly returnsCredential?: string | undefined;
  /** Its answer, as `answerSchema` reads it. */
  readonly output: JsonNode;
}

/** The contracts of functions in the worker's own namespace. */
export const ownContracts = <C extends { readonly id: string }>(
  name: string,
  contracts: readonly C[]
): C[] => contracts.filter((contract) => isOwnId(name, contract.id));

const markedProblems = (
  contract: CredentialContract,
  worker: {
    readonly deny: readonly string[];
    readonly permissions: string;
    readonly entry: string;
  }
): string[] => [
  ...(worker.deny.some((glob) => matchesGlob(glob, contract.id, undefined))
    ? []
    : [
        `${contract.id} returns a credential and agent-guard's default deny list does not hold it. Fix: add it to DEFAULT_DENY in workers/agent-guard/src/settings.ts, with a comment saying why`,
      ]),
  ...(deniedIn(worker.permissions).some((glob) =>
    matchesGlob(glob, contract.id, undefined)
  )
    ? []
    : [
        `${contract.id} returns a credential and iii-permissions.yaml does not deny it. Fix: add the rule "!${contract.id}", with a comment saying why`,
      ]),
  ...(helperFirst(worker.entry) && optOutReason(worker.entry) === undefined
    ? []
    : [
        `${contract.id} returns a credential, which the engine's traces would keep. Fix: make import "iii-effect/private"; the first line of src/index.ts, with no opt-out`,
      ]),
];

/** What breaks the credential rule in one worker. */
export const credentialProblems = (worker: {
  readonly name: string;
  readonly contracts: readonly CredentialContract[];
  /** agent-guard's default deny list. */
  readonly deny: readonly string[];
  readonly permissions: string;
  /** The worker's src/index.ts. */
  readonly entry: string;
  readonly allowed: Allowed;
}): string[] =>
  // Only what the worker serves: a contract it holds for another worker's function (connect's for
  // iii's auth) is that worker's to mark.
  ownContracts(worker.name, worker.contracts).flatMap((contract) => {
    if (contract.returnsCredential !== undefined) {
      return markedProblems(contract, worker);
    }
    const allowed = worker.allowed[contract.id] ?? {};
    return credentialFields(contract.output)
      .filter(({ path }) => allowed[path] === undefined)
      .map(
        ({ path, why }) =>
          `${contract.id} answers ${path}, ${why}. Fix: if it is one, keep it out of the answer, or mark the contract returnsCredential with who it is for; if it is not, list it in ${ALLOW_FILE} with why`
      );
  });

/** Entries of the allow list that no longer name a field the check would flag. */
export const staleAllowed = (
  allowed: Allowed,
  flagged: ReadonlyMap<string, readonly string[]>
): string[] =>
  Object.entries(allowed).flatMap(([id, fields]) =>
    Object.keys(fields).flatMap((field) =>
      flagged.get(id)?.includes(field) === true
        ? []
        : [
            `${ALLOW_FILE} allows ${id} ${field}, which the check no longer flags. Fix: take it off the list`,
          ]
    )
  );

/** Entries the allow list gained since `before`: it only shrinks. */
export const grownAllowed = (allowed: Allowed, before: Allowed): string[] =>
  Object.entries(allowed).flatMap(([id, fields]) =>
    Object.keys(fields).flatMap((field) =>
      before[id]?.[field] === undefined
        ? [
            `${ALLOW_FILE} gained ${id} ${field}: the list only shrinks. Fix: rename the field so it does not read as a credential, or mark the contract returnsCredential`,
          ]
        : []
    )
  );

/** The allow list in a file's text; none when it is not in the agreed shape. */
export const readAllowed = Schema.decodeUnknownOption(
  Schema.fromJsonString(AllowedFile)
);

/** The allow list as it was at a commit; none where it did not exist yet. */
export const allowedAt = (
  root: string,
  commit: string
): Option.Option<Allowed> => {
  try {
    return readAllowed(
      execFileSync("git", ["show", `${commit}:${ALLOW_FILE}`], {
        cwd: root,
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
      })
    );
  } catch {
    return Option.none();
  }
};
