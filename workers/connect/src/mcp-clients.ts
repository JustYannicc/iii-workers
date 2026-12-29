// The clients of iii's MCP door, one per coding agent, kept by connect. A person makes one on
// connect's own page (agent-key-page.ts): the key goes to the secret store with connect as its only
// reader, so the person has it with their other credentials, and connect keeps its digest. They
// take it back on the Coding agents page, which deletes it there too. The door, the worker
// mcp-server, reads the digests to check a key; no function answers a key.
import { createHash, randomBytes } from "node:crypto";

import { Effect, Redacted, Schema } from "effect";
import { call, callerName, EvlogLogger, implement } from "iii-effect";
import { stateGet } from "iii-effect/state";

import { now } from "./accounts.ts";
import { AGENT_KEY_PATH } from "./agent-key-view.ts";
import type { ClientFunctions } from "./contracts.ts";
import {
  KeptBoundedMcpClient,
  KeptMcpClient,
  McpClient,
  mcpClientsList,
  mcpClientsRevoke,
  mcpClientsShown,
  NotOwnerOf,
} from "./contracts.ts";
import { Operator } from "./operator.ts";
import { allowPlace } from "./place.ts";
import { collection } from "./records.ts";
import { saveThenKeep } from "./save-then-keep.ts";
import { TokenStore } from "./token-store.ts";

/** The worker that checks bearers, and the only one answered. */
const DOOR = "mcp-server";

/** Where the door's clients are kept: those that may use everything it offers, and those held to a list. */
export const DOOR_SCOPES = {
  all: "connect.mcp-clients",
  bounded: "connect.mcp-clients-bounded",
} as const;

/** Clients that may use everything the door offers. One that names functions is left out. */
const clients = collection(DOOR_SCOPES.all, KeptMcpClient);
/** Clients held to a list. One that does not decode is left out, so its key opens nothing. */
const bounded = collection(DOOR_SCOPES.bounded, KeptBoundedMcpClient);

/** iii's own chats whose key a person withdrew: connect makes them no other by itself (own-chat-keys.ts). */
const withdrawn = collection(
  "connect.own-chats-withdrawn",
  Schema.Struct({ label: McpClient.fields.label })
);
/** A label holds any text, so its digest is the key. */
const markOf = (label: string) =>
  createHash("sha256").update(label).digest("hex");
export const withdrawnChats = {
  forget: (label: string) => withdrawn.remove(markOf(label)),
  labels: withdrawn.list.pipe(
    Effect.map((marks) => marks.map(({ label }) => label))
  ),
};

/** Whether anything is stored under `id`, readable or not. A failed read fails the call. */
const isStored = (scope: string, id: string) =>
  call(stateGet, { key: id, scope }).pipe(
    Effect.orDie,
    Effect.map((value) => value !== null && value !== undefined)
  );

/** Where a client's key is kept in the secret store. */
export const bearerName = (id: string) =>
  `MCP_SERVER_CLIENT_${id.toUpperCase().replaceAll("-", "_")}_TOKEN`;

/**
 * A new client's id: its label in lowercase and dashes, and a random part, so no two attempts ever
 * share an id or the name a key is saved under, whatever is made or taken back at the same time. Ids
 * taken back are not remembered, and what a door keeps under one can outlive its client: the random
 * part is long enough that none comes twice. Both together are the 32 characters an id may have.
 */
const newId = (label: string) => {
  const base =
    label
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, "")
      .slice(0, 19)
      .replaceAll(/-+$/gu, "") || "client";
  return `${base}-${randomBytes(6).toString("hex")}`;
};

export const mcpClientsListLive = implement(mcpClientsList, (input) =>
  Effect.gen(function* listClients() {
    const caller = yield* callerName;
    if (caller !== DOOR) {
      return yield* new NotOwnerOf({ worker: DOOR });
    }
    // The door's fields alone: what it checks a bearer against, and nothing it does not need.
    const kept = yield* clients.list;
    const all = kept.map(({ digest, id, label }) => ({ digest, id, label }));
    const held = yield* bounded.list;
    if (input.supports_functions !== true) {
      // A door that holds nobody to a list would let these use everything.
      const log = yield* EvlogLogger;
      log.set({ connect: { mcp_clients_left_out: held.length } });
      return { clients: all };
    }
    return {
      clients: [
        ...all,
        ...held.map(({ digest, functions, id, label }) => ({
          digest,
          functions,
          id,
          label,
        })),
      ],
    };
  })
);

type Shown = typeof mcpClientsShown.output.Type;

/** Where a person makes a key, or why nowhere: the page needs their Tailscale login. */
const whereToCreate = (
  base: string,
  onTailnet: boolean,
  logins: readonly string[]
): Shown["create"] => {
  if (!onTailnet) {
    return { state: "unavailable", why: "no_tailnet" };
  }
  return logins.length === 0
    ? { state: "unavailable", why: "no_login" }
    : { state: "open", url: new URL(AGENT_KEY_PATH, base).href };
};

/** A client as the page shows it: never its digest. */
const rowOf = ({
  id,
  label,
  made,
  own,
}: Pick<typeof KeptMcpClient.Type, "id" | "label" | "made" | "own">) => ({
  id,
  label,
  ...(made !== undefined && { made }),
  ...(own && { own }),
});

/** The clients connect made itself, for iii's own chats. */
export const ownClients = clients.list.pipe(
  Effect.map((kept) => kept.filter(({ own }) => own === true))
);

export const mcpClientsShownLive = implement(mcpClientsShown, () =>
  Effect.gen(function* shown() {
    const { allowLogins, mcpEndpoint, ownChats } = yield* Operator;
    const { base, onTailnet } = yield* allowPlace;
    if (mcpEndpoint && "invalid" in mcpEndpoint) {
      const log = yield* EvlogLogger;
      log.set({ connect: { mcp_endpoint_invalid: mcpEndpoint.invalid } });
    }
    const kept = yield* clients.list;
    const held = yield* bounded.list;
    const without = (yield* withdrawnChats.labels).filter((label) =>
      ownChats.includes(label)
    );
    return {
      clients: [
        ...kept.map(rowOf),
        ...held.map((client) => ({
          ...rowOf(client),
          functions: client.functions,
        })),
      ],
      create: whereToCreate(base, onTailnet, allowLogins),
      endpoint:
        mcpEndpoint && "url" in mcpEndpoint
          ? { auth: "bearer", state: "configured", url: mcpEndpoint.url }
          : { state: "not_configured" },
      ...(without.length > 0 && { withdrawn: without }),
    } satisfies Shown;
  })
);

/** What a new client is held to, and who it is for: one of iii's own chats never has a list. */
type NewClient =
  | {
      /** The only functions it may use; none given means all the door offers. */
      readonly functions?: typeof ClientFunctions.Type | undefined;
      readonly own?: never;
    }
  | { readonly functions?: never; readonly own: true };

/**
 * Saves a key a person's page made (agent-key-page.ts), or connect for a chat of iii's own
 * (own-chat-keys.ts), and then keeps its digest, which is what makes it work: the client's id and
 * the name the key is saved under, or why there is no client.
 */
export const addClient = Effect.fn("connect.addMcpClient")(function* addClient(
  label: string,
  key: Redacted.Redacted,
  { functions, own }: NewClient = {}
) {
  const kept = [...(yield* clients.list), ...(yield* bounded.list)];
  const digest = createHash("sha256")
    .update(Redacted.value(key), "ascii")
    .digest("hex");
  if (kept.some((client) => client.digest === digest)) {
    return { why: "known" } as const;
  }
  const id = newId(label);
  const name = bearerName(id);
  const made = yield* now;
  const became = yield* saveThenKeep(
    name,
    key,
    functions === undefined
      ? {
          keep: clients.create(id, {
            digest,
            id,
            label,
            made,
            ...(own && { own }),
          }),
          undo: clients.remove(id),
        }
      : {
          keep: bounded.create(id, { digest, functions, id, label, made }),
          undo: bounded.remove(id),
        }
  );
  return became === "saved"
    ? ({ id, name } as const)
    : ({ why: became } as const);
});

export const mcpClientsRevokeLive = implement(mcpClientsRevoke, (input) =>
  Effect.gen(function* revokeClient() {
    const log = yield* EvlogLogger;
    const store = yield* TokenStore;
    const known = yield* Effect.all([
      isStored(DOOR_SCOPES.all, input.id),
      isStored(DOOR_SCOPES.bounded, input.id),
    ]);
    // As stored, so a record that no longer decodes is still taken back, with its key.
    if (!known.some(Boolean)) {
      return { revoked: false };
    }
    // Before the record goes: connect would make this chat another key at its next start.
    for (const { id, label } of yield* ownClients) {
      if (id === input.id) {
        yield* withdrawn.set(markOf(label), { label });
      }
    }
    // The records first, so the door stops taking the bearer even if the store is slow to forget it.
    yield* clients.remove(input.id);
    yield* bounded.remove(input.id);
    yield* store.remove(bearerName(input.id)).pipe(
      Effect.tapError((failure) =>
        Effect.logWarning(
          `the bearer of ${input.id} stays in the secret store: ${failure.reason}`
        )
      ),
      Effect.ignore
    );
    log.set({ connect: { mcp_client: input.id } });
    return { revoked: true };
  })
);
