// The person grants a particular sign-in. Only mcp-access reads those decisions.
// It rechecks the binding at use, so a later generation never inherits a grant.
import { Clock, Effect, Option } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import {
  mcpGrantsGrant,
  mcpGrantsList,
  mcpGrantsStop,
  NotOwnerOf,
  STOCK_READ_TIMEOUT_MS,
} from "./contracts.ts";
import {
  mcpAccounts,
  mcpService,
  mcpServices,
  serviceIds,
} from "./mcp-account-records.ts";
import { guarded, owned } from "./mcp-accounts.ts";
import { managedSnapshot, refused, signedBinding } from "./mcp-client-calls.ts";
import {
  clearGrant,
  currentForGrant,
  matchesAccount,
  revisionOf,
  supportsGrants,
} from "./mcp-grant-state.ts";
import { labelFits, nameCollides, serverName } from "./mcp-names.ts";
import { mayStart } from "./start-service.ts";

const BROKER = "mcp-access";

export const mcpGrantsListLive = implement(mcpGrantsList, () =>
  Effect.gen(function* listGrants() {
    if ((yield* CurrentInvocation)?.caller?.worker !== BROKER) {
      return yield* new NotOwnerOf({ worker: BROKER });
    }
    const service = (yield* mcpServices).find(supportsGrants);
    if (!service) {
      return { grants: [] };
    }
    // No grant is usable when the manager cannot confirm its current template.
    const snapshot = yield* managedSnapshot.pipe(
      Effect.timeout(STOCK_READ_TIMEOUT_MS),
      Effect.option
    );
    if (Option.isNone(snapshot)) {
      return { grants: [] };
    }
    const ids = yield* serviceIds;
    const grants = [];
    // Read decisions after the remote check so Stop takes effect while it is pending.
    for (const account of yield* mcpAccounts.list) {
      const { grant, server, label, fingerprint } = account;
      if (
        grant &&
        currentForGrant(service, account, snapshot.value) &&
        grant.binding.fingerprint === fingerprint &&
        !nameCollides(server, service.id, ids)
      ) {
        grants.push({
          ...grant,
          server,
          label,
          service: service.id,
          agents: ["*"] as const,
        });
      }
    }
    (yield* EvlogLogger).set({ connect: { mcp_grants: grants.length } });
    return { grants };
  })
);

export const mcpGrantsGrantLive = implement(mcpGrantsGrant, (input) =>
  Effect.gen(function* grantAccess() {
    const log = yield* EvlogLogger;
    const service = yield* mcpService(input.service);
    yield* mayStart(service);
    const { server, record } = yield* owned(service, input.label, "grant");
    if (!record || revisionOf(record) !== input.revision) {
      return yield* refused("grant_changed");
    }
    yield* guarded(service.id);
    const binding = yield* signedBinding(server, record.fingerprint);
    if (binding.generation !== input.generation) {
      return yield* refused("grant_changed");
    }
    const grant = { binding, granted_at: yield* Clock.currentTimeMillis };
    const revision = crypto.randomUUID();
    const saved = yield* mcpAccounts.modify(server, (current) =>
      matchesAccount(current, service) &&
      current.server === server &&
      current.fingerprint === binding.fingerprint &&
      revisionOf(current) === input.revision
        ? Option.some({ ...current, grant, revision })
        : Option.none()
    );
    if (Option.isNone(saved)) {
      return yield* refused("grant_changed");
    }
    log.set({
      connect: {
        service: service.id,
        mcp_account: input.label,
        mcp_grant: true,
      },
    });
    return { granted: true as const };
  })
);

export const mcpGrantsStopLive = implement(mcpGrantsStop, (input) =>
  Effect.gen(function* stopAccess() {
    if (!labelFits(input.service, input.label)) {
      return yield* refused("label_invalid");
    }
    yield* clearGrant(serverName(input.service, input.label));
    (yield* EvlogLogger).set({
      connect: {
        service: input.service,
        mcp_account: input.label,
        mcp_grant: false,
      },
    });
    return { stopped: true as const };
  })
);
