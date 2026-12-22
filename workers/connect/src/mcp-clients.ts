// The clients of iii's MCP door, one per coding agent, kept by connect. A person makes one on
// connect's own page (agent-key-page.ts): the key goes to the secret store with connect as its only
// reader, so the person has it with their other credentials, and connect keeps its digest. They
// take it back on the Coding agents page, which deletes it there too. The door, the worker
// mcp-server, reads the digests to check a key; no function answers a key.
import { createHash, randomBytes } from "node:crypto";

import { Effect, Option, Redacted } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import { now } from "./accounts.ts";
import { AGENT_KEY_PATH } from "./agent-key-view.ts";
import {
  KeptMcpClient,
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

const clients = collection("connect.mcp-clients", KeptMcpClient);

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

export const mcpClientsListLive = implement(mcpClientsList, () =>
  Effect.gen(function* listClients() {
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (caller !== DOOR) {
      return yield* new NotOwnerOf({ worker: DOOR });
    }
    // The door's fields alone: what it checks a bearer against, and nothing it does not need.
    const kept = yield* clients.list;
    return {
      clients: kept.map(({ digest, id, label }) => ({ digest, id, label })),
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

export const mcpClientsShownLive = implement(mcpClientsShown, () =>
  Effect.gen(function* shown() {
    const { allowLogins, mcpEndpoint } = yield* Operator;
    const { base, onTailnet } = yield* allowPlace;
    if (mcpEndpoint && "invalid" in mcpEndpoint) {
      const log = yield* EvlogLogger;
      log.set({ connect: { mcp_endpoint_invalid: mcpEndpoint.invalid } });
    }
    const kept = yield* clients.list;
    return {
      clients: kept.map(({ id, label, made }) =>
        made === undefined ? { id, label } : { id, label, made }
      ),
      create: whereToCreate(base, onTailnet, allowLogins),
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
  key: Redacted.Redacted
) {
  const kept = yield* clients.list;
  const digest = createHash("sha256")
    .update(Redacted.value(key), "ascii")
    .digest("hex");
  if (kept.some((client) => client.digest === digest)) {
    return { why: "known" } as const;
  }
  const id = newId(label);
  const name = bearerName(id);
  const made = yield* now;
  const became = yield* saveThenKeep(name, key, {
    keep: clients.create(id, { digest, id, label, made }),
    undo: clients.remove(id),
  });
  return became === "saved"
    ? ({ id, name } as const)
    : ({ why: became } as const);
});

export const mcpClientsRevokeLive = implement(mcpClientsRevoke, (input) =>
  Effect.gen(function* revokeClient() {
    const log = yield* EvlogLogger;
    const store = yield* TokenStore;
    const known = yield* clients.get(input.id);
    if (Option.isNone(known)) {
      return { revoked: false };
    }
    // The record first, so the door stops taking the bearer even if the store is slow to forget it.
    yield* clients.remove(input.id);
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
