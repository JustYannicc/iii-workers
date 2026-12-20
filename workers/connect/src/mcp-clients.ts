// The clients of iii's MCP door, one per coding agent, kept by connect: the person makes and takes
// them back on the Connections page. Connect makes each bearer (32 random bytes as lowercase hex),
// writes it straight to the secret store, where the person copies it into the agent, and keeps
// only its digest. No answer names where it is kept, and the page shows only the label. The door,
// the worker mcp-server, reads the digests to check a bearer; no function answers a bearer.
import { createHash, randomBytes } from "node:crypto";

import { Effect, Option, Redacted } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import { now } from "./accounts.ts";
import {
  KeptMcpClient,
  mcpClientsCreate,
  mcpClientsList,
  mcpClientsRevoke,
  mcpClientsShown,
  NotOwnerOf,
} from "./contracts.ts";
import { unavailable as serviceUnavailable } from "./failures.ts";
import { Operator } from "./operator.ts";
import { collection } from "./records.ts";
import { say } from "./said.ts";
import { TokenStore } from "./token-store.ts";

/** The worker that checks bearers, and the only one answered. */
const DOOR = "mcp-server";

const clients = collection("connect.mcp-clients", KeptMcpClient);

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
  serviceUnavailable("mcp-clients", say("mcp-clients.store-refused"));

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

export const mcpClientsShownLive = implement(mcpClientsShown, () =>
  Effect.gen(function* shown() {
    const { mcpEndpoint } = yield* Operator;
    if (mcpEndpoint && "invalid" in mcpEndpoint) {
      const log = yield* EvlogLogger;
      log.set({ connect: { mcp_endpoint_invalid: mcpEndpoint.invalid } });
    }
    const kept = yield* clients.list;
    return {
      clients: kept.map(({ id, label, made }) =>
        made === undefined ? { id, label } : { id, label, made }
      ),
      endpoint:
        mcpEndpoint && "url" in mcpEndpoint
          ? { auth: "bearer", state: "configured", url: mcpEndpoint.url }
          : { state: "not_configured" },
    } satisfies typeof mcpClientsShown.output.Type;
  })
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
    const at = yield* now;
    const made = yield* clients.create(id, {
      digest,
      id,
      label: input.label,
      made: at,
    });
    if (!made) {
      // Another client took the id meanwhile: its bearer is not this one, so this one goes.
      yield* store.remove(name).pipe(Effect.ignore);
      return yield* unavailable();
    }
    log.set({ connect: { mcp_client: id } });
    return { id, label: input.label };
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
