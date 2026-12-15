// The clients of iii's MCP door, one per coding agent, kept by connect: the person makes and takes
// them back on the Connections page. Connect makes each bearer (32 random bytes as lowercase hex),
// writes it straight to the secret store, where the person copies it into the agent, and keeps
// only its digest. The door, the worker mcp-server, reads the digests to check a bearer; no
// function answers a bearer.
import { createHash, randomBytes } from "node:crypto";

import { Effect, Option, Redacted } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import {
  McpClient,
  mcpClientsCreate,
  mcpClientsList,
  mcpClientsRevoke,
  mcpClientsShown,
  NotOwnerOf,
  ServiceUnavailable,
} from "./contracts.ts";
import { collection } from "./records.ts";
import { TokenStore } from "./token-store.ts";

/** The worker that checks bearers, and the only one answered. */
const DOOR = "mcp-server";

const clients = collection("connect.mcp-clients", McpClient);

/** Where a client's bearer is kept in the secret store. */
export const bearerName = (id: string) =>
  `MCP_SERVER_CLIENT_${id.toUpperCase().replaceAll("-", "_")}_TOKEN`;

/** A client's id from its label: lowercase, dashes, and a number when the label is taken. */
const idFor = (label: string, taken: readonly string[]) => {
  const base =
    label
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-+|-+$/gu, "")
      .slice(0, 28)
      .replaceAll(/-+$/gu, "") || "client";
  let id = base;
  for (let more = 2; taken.includes(id); more += 1) {
    id = `${base}-${more}`;
  }
  return id;
};

const unavailable = () =>
  new ServiceUnavailable({
    reason:
      "the secret store did not take the client's bearer; nothing was made",
    service: "mcp-clients",
  });

export const mcpClientsListLive = implement(mcpClientsList, () =>
  Effect.gen(function* listClients() {
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (caller !== DOOR) {
      return yield* new NotOwnerOf({ worker: DOOR });
    }
    return { clients: yield* clients.list };
  })
);

export const mcpClientsShownLive = implement(mcpClientsShown, () =>
  clients.list.pipe(
    Effect.map((kept) => ({
      clients: kept.map(({ id, label }) => ({
        id,
        label,
        secret: `secret://${bearerName(id)}`,
      })),
    }))
  )
);

export const mcpClientsCreateLive = implement(mcpClientsCreate, (input) =>
  Effect.gen(function* createClient() {
    const log = yield* EvlogLogger;
    const store = yield* TokenStore;
    const kept = yield* clients.list;
    const id = idFor(
      input.label,
      kept.map((client) => client.id)
    );
    const bearer = randomBytes(32).toString("hex");
    const name = bearerName(id);
    const written = yield* store
      .write(name, Redacted.make(bearer), Option.none())
      .pipe(Effect.mapError(unavailable));
    if (!written) {
      return yield* unavailable();
    }
    const digest = createHash("sha256").update(bearer, "ascii").digest("hex");
    const made = yield* clients.create(id, { digest, id, label: input.label });
    if (!made) {
      // Another client took the id meanwhile: its bearer is not this one, so this one goes.
      yield* store.remove(name).pipe(Effect.ignore);
      return yield* unavailable();
    }
    log.set({ connect: { mcp_client: id } });
    return { id, label: input.label, secret: `secret://${name}` };
  })
);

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
