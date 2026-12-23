import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { action, changes, consoleRuntime } from "iii-effect-ui";
import { call } from "iii-effect/client";

import {
  accountChanged,
  keeperSettingsChanged,
  keeperStatus,
  stepsWorkersChanged,
  storeChanged,
} from "../../src/contracts.ts";
import { downOnOwnServer } from "../../src/own-server.ts";
import { connectionsListPhrases } from "../../src/phrases/connections-list.ts";
import { VAULT_APP } from "../../src/vault-app.ts";
import type { Installation } from "./page-lists.ts";

export type KeeperAnswer = typeof keeperStatus.output.Type;
type VaultStatus = NonNullable<Installation["status"]>;

// A previous Connect returned not_in_use only after a successful vault check.
// A working local store, or a count of saved keys, proves nothing about access.
export const vaultStatus = (answer: KeeperAnswer): VaultStatus | undefined => {
  const vault = answer.keeper === VAULT_APP.worker ? answer : answer.vault;
  if (vault === undefined) {
    return answer.state === "not_in_use" ? { state: "working" } : undefined;
  }
  const { reason, state } = vault;
  if (state === "not_in_use") {
    return;
  }
  const explanation = reason ?? (state === "working" ? "ok" : "unavailable");
  return {
    ...downOnOwnServer(reason),
    state,
    said: connectionsListPhrases[`connections-list.${explanation}`],
  };
};

/** Whether an app is the one the keeper speaks for (src/vault-app.ts says what follows). */
export const isVault = ({ worker }: Installation): boolean =>
  worker === VAULT_APP.worker;

export const reportsVault = (apps: readonly Installation[]) =>
  apps.some((app) => isVault(app) && app.status !== undefined);

// Older workers may declare only their needs. Keep the reported destination,
// or use the unique form Connect found. Never guess an installation's id.
export const withVault = (
  apps: readonly Installation[],
  keeper: KeeperAnswer | null | undefined
): readonly Installation[] => {
  const declared = apps.filter(isVault);
  const current = declared.find((app) => app.status !== undefined);
  const form = keeper?.vault_configuration_id;
  const settings =
    current?.settings ??
    declared.find((app) => app.settings !== undefined)?.settings ??
    (form === undefined
      ? undefined
      : { configuration_id: form, field: "vault" });
  const destination = settings === undefined ? {} : { settings };
  const status = current?.status ?? (keeper ? vaultStatus(keeper) : undefined);
  if (declared.length === 0 && status === undefined && keeper !== null) {
    return apps;
  }
  const app: Installation = {
    ...VAULT_APP,
    needs: current?.needs ?? declared[0]?.needs ?? [],
    ...destination,
    status: status ?? {
      state: "cant_check",
      said: connectionsListPhrases["connections-list.unavailable"],
    },
  };
  return [...apps.filter((each) => !isVault(each)), app];
};

// A plain read asks no keeper anything new; Check now may wait on one request to the vault.
const READ = { timeout: "20 seconds" } as const;

const changed = consoleRuntime.atom(
  changes([
    accountChanged,
    storeChanged,
    keeperSettingsChanged,
    stepsWorkersChanged,
  ])
);

const returned = consoleRuntime.atom(changes([]));
const refresh = Atom.make((get) => ({
  changed: get(changed),
  returned: get(returned),
}));
const ordinary = consoleRuntime.atom((get) => {
  get(refresh);
  return call(keeperStatus, {}, READ);
});

export const CHECK_NOW = { fresh: true } as const;
const checked = action(keeperStatus, READ);
const request = Atom.make<{
  readonly when: Atom.Type<typeof refresh>;
  readonly fresh: boolean;
} | null>(null);

// The button and Settings close each issue one request. Tab focus or a change
// switches the row back to ordinary reads without replaying the request.
export const keeperRead = Atom.make((get) => {
  const current =
    get(request)?.when === get(refresh) ? get(checked) : get(ordinary);
  return current.waiting
    ? AsyncResult.waitingFrom(get.self<Atom.Type<typeof ordinary>>())
    : current;
});
export const keeperShown = keeperRead;
export const checkKeeper = Atom.writable(
  (get) => get(checked),
  (ctx, input: { readonly fresh?: true }) => {
    ctx.set(checked, input);
    ctx.set(request, { when: ctx.get(refresh), fresh: input.fresh === true });
    // A caller awaiting this write must see the new request inside the same batch.
    ctx.refreshSelf();
  }
);

// The listing may still be cached on focus. Closing Settings, a keeper change
// or a failed retry ends the override from the last successful check.
export const keeperFresh = Atom.make((get) => {
  const latest = get(request);
  if (latest?.fresh !== true || latest.when.changed !== get(changed)) {
    return;
  }
  get.mount(keeperRead);
  return get(checked);
});
