// The clients of iii's MCP door, one per coding agent, kept by connect. A person makes one on
// connect's own page (agent-key-page.ts): the key goes to the secret store with connect as its only
// reader, so the person has it with their other credentials, and connect keeps its digest. They
// take it back on the Coding agents page, which deletes it there too. The door, the worker
// mcp-server, reads the digests to check a key; no function answers a key.
import { createHash, randomBytes } from "node:crypto";

import { Effect, Option, Redacted, Schema } from "effect";
import { call, CurrentInvocation, EvlogLogger, implement } from "iii-effect";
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
 * share an id or the name a key is saved under, whatever is made or taken back at the same time.
 */
const newId = (label: string) => {
  const base =
    label
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, "")
      .slice(0, 23)
      .replaceAll(/-+$/gu, "") || "client";
  return `${base}-${randomBytes(4).toString("hex")}`;
};

export const mcpClientsListLive = implement(mcpClientsList, (input) =>
  Effect.gen(function* listClients() {
    const caller = (yield* CurrentInvocation)?.caller?.worker;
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

/** Where a person changes what a key held to a list may use: the page that makes keys, asked for this one. */
const listUrl = (create: string, id: string) => {
  const url = new URL(create);
  url.searchParams.set("client", id);
  return url.href;
};

/** A client as the page shows it: never its digest. */
const rowOf = ({
  id,
  label,
  made,
}: Pick<typeof KeptMcpClient.Type, "id" | "label" | "made">) =>
  made === undefined ? { id, label } : { id, label, made };

/** One held to a list, with where to change the list while that page can be opened. */
const heldRow = (
  client: typeof KeptBoundedMcpClient.Type,
  create: Shown["create"]
) => {
  const row = { ...rowOf(client), functions: client.functions };
  return create.state === "open"
    ? { ...row, edit: listUrl(create.url, client.id) }
    : row;
};

export const mcpClientsShownLive = implement(mcpClientsShown, () =>
  Effect.gen(function* shown() {
    const { allowLogins, mcpEndpoint } = yield* Operator;
    const { base, onTailnet } = yield* allowPlace;
    if (mcpEndpoint && "invalid" in mcpEndpoint) {
      const log = yield* EvlogLogger;
      log.set({ connect: { mcp_endpoint_invalid: mcpEndpoint.invalid } });
    }
    const kept = yield* clients.list;
    const held = yield* bounded.list;
    const create = whereToCreate(base, onTailnet, allowLogins);
    return {
      clients: [
        ...kept.map(rowOf),
        ...held.map((client) => heldRow(client, create)),
      ],
      create,
      endpoint:
        mcpEndpoint && "url" in mcpEndpoint
          ? { auth: "bearer", state: "configured", url: mcpEndpoint.url }
          : { state: "not_configured" },
    } satisfies Shown;
  })
);

/**
 * Saves a key its own page made (agent-key-page.ts) and then keeps its digest, which is what makes
 * it work: the client's id and the name the key is saved under, or why there is no client.
 */
export const addClient = Effect.fn("connect.addMcpClient")(function* addClient(
  label: string,
  key: Redacted.Redacted,
  /** The only functions it may use; none given means all the door offers. */
  functions?: typeof ClientFunctions.Type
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
          keep: clients.create(id, { digest, id, label, made }),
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

/** Which list a page showed: changed since when the stored one no longer gives the same. */
const markOf = (functions: typeof ClientFunctions.Type) =>
  createHash("sha256").update(functions.join("\n")).digest("hex");

/** Whether an address or a form names a client at all: only such an id is looked up. */
const isId = Schema.is(McpClient.fields.id);

/** The client held to a list under `id`, for the page that changes the list, or why it has none. */
export const heldClient = Effect.fn("connect.heldMcpClient")(
  function* heldClient(id: string) {
    if (!isId(id)) {
      return { why: "gone" } as const;
    }
    const held = yield* bounded.get(id);
    if (Option.isSome(held)) {
      const { functions, label } = held.value;
      return { functions, id, label, mark: markOf(functions) } as const;
    }
    const all = yield* clients.get(id);
    return { why: Option.isSome(all) ? "all" : "gone" } as const;
  }
);

/**
 * Holds a client to `functions` instead of the list its person was shown (`mark`), if that is still
 * its list. A client that may use everything, and one revoked meanwhile, is never written.
 */
export const changeFunctions = Effect.fn("connect.changeMcpClient")(
  function* changeFunctions(
    id: string,
    mark: string,
    functions: typeof ClientFunctions.Type
  ) {
    if (!isId(id)) {
      return { why: "gone" } as const;
    }
    const changed = yield* bounded.modify(id, (client) =>
      markOf(client.functions) === mark
        ? Option.some({ ...client, functions })
        : Option.none()
    );
    if (Option.isSome(changed)) {
      return {
        before: changed.value.before.functions.length,
        label: changed.value.after.label,
      } as const;
    }
    const left = yield* bounded.get(id);
    return { why: Option.isSome(left) ? "other_list" : "gone" } as const;
  }
);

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
