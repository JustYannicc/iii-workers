// What the page shows, as plain data: the services connect offers now, grouped by the sign-in they
// share (a suite), each with its accounts, their state, the one action each offers, and what the
// suite still needs before anyone can connect it (an OAuth app the instance has not been given). Stored
// descriptions without a running worker stay separate, even in a suite that still has a sign-in.
import { canConnect, notYetOf } from "../../src/connection-status.ts";
import { isServiceAccount } from "../../src/contracts.ts";
import type {
  ServiceAccountRow as Account,
  listAccounts,
  listClients,
  listServices,
  signIn,
} from "../../src/contracts.ts";
import { accountNames, readable } from "./account-name.ts";
import { appOf } from "./oauth-client-rows.ts";
import type { Installation } from "./page-lists.ts";
import type { WebBlock, WebOptions, WebReadiness } from "./web-readiness.ts";

export type { ServiceAccountRow as Account } from "../../src/contracts.ts";

/** One service connect offers: an entry of what connect::services::list returns. */
export type ServiceEntry =
  (typeof listServices.output.Type)["services"][number];

export type Unserved = NonNullable<
  (typeof listServices.output.Type)["unserved"]
>[number];

/** What connect::accounts::sign-in takes. */
export type SignInInput = typeof signIn.input.Type;

/** One sign-in's OAuth app, as connect::clients::list says. */
export type ClientEntry = (typeof listClients.output.Type)["clients"][number];

/** What the page shows: the services a person can connect now, every account, and the apps. */
export interface Snapshot {
  readonly refused_registrations?: (typeof listServices.output.Type)["refused_registrations"];
  readonly unavailable?: readonly Installation[];
  readonly unserved?: readonly Unserved[];
  readonly services: (typeof listServices.output.Type)["services"];
  readonly accounts: readonly Account[];
  /** Which sign-ins need an OAuth app the instance has not been given yet. */
  readonly clients: (typeof listClients.output.Type)["clients"];
  /** Why connect's pages cannot trust who is asking now, when they cannot (connect::services::list). */
  readonly warning?: (typeof listServices.output.Type)["warning"];
}

export type ProviderReview = NonNullable<ClientEntry["first_sign_ins"]>[number];

/**
 * The sign-in a click requests. The page chooses the browser and confirms any
 * registered app before opening its provider in a new tab.
 */
export interface Action {
  readonly first?: ProviderReview;
  /** Consume the picker choice only once its sign-in opens. */
  readonly onClientUsed?: () => void;
  readonly origin?: string;
  readonly appAccount?: string;
  readonly kind: "sign-in";
  readonly input: SignInInput;
  /**
   * The consent connect gave, after the person's yes, to replace a key kept where this
   * account's declared copy goes that connect did not write: sent with this sign-in alone.
   */
  readonly replace?: string;
}

export interface TurnOn {
  readonly service: string;
  readonly name: string;
  readonly action: Action;
}

export interface AccountRow {
  readonly displayName?: string | undefined;
  readonly serviceName?: string;
  readonly account: string;
  /**
   * Whether the person chose the name: until then it is connect's tag (main, or a label taken from
   * whom the service says it is), which the page does not show as a name.
   */
  readonly named: boolean;
  /** Words the person put on it, such as personal or work. */
  readonly labels: readonly string[];
  /** The plain fields given with its key, each with what the form called it. */
  readonly details: readonly {
    readonly label: string;
    readonly value: string;
  }[];
  /** Who it is at the service: an email, a user name. Not shown while `whoUnknown`. */
  readonly who: string;
  /**
   * The service says nobody's name for its key (connect's identity_unknown): `who` is connect's own
   * placeholder, so the row shows the account's name alone.
   */
  readonly whoUnknown?: boolean;
  /**
   * A key saved without a check, since its service cannot check one without using it, that no
   * request has used yet (connect's key_unchecked): not known to work.
   */
  readonly unchecked?: boolean;
  readonly isDefault: boolean;
  readonly delivers?: true;
  readonly deliveryPending?: true;
  /**
   * The services with a copy a pending switch waits for, while the account has none of them on:
   * the names of those the person can turn on now.
   */
  readonly switchNeeds?: readonly string[];
  /**
   * The names of what this account can turn on before the server can use them with it: the default
   * account's while it has on no service whose copy follows it (copyNeedsOf), or one whose own copy
   * waits on the person's Allow while its service is off (allowOf).
   */
  readonly copyNeeds?: readonly string[];
  /** The names of its services with a copy of its own that the person has allowed. */
  readonly ownAllowed?: readonly string[];
  /** A service whose copy waits on a key kept there that this page cannot replace for it. */
  readonly copyBlocked?: string;
  /** Every service whose copy for this account waits on a key connect did not write. */
  readonly keptAt?: readonly string[];
  readonly needsPerson: boolean;
  readonly siteBlocked?: boolean;
  /** Every service this account has on is waiting to allow sign-in. */
  readonly renewalBlocked?: true;
  /** Why it needs a person, or why the last check did not go through. */
  readonly note?: string;
  /** The ids of the suite's services it has on. */
  readonly services?: readonly string[];
  /** The names of the suite's services it has on. */
  readonly on: readonly string[];
  readonly again: Action | undefined;
  readonly turnOn: readonly TurnOn[];
  /** The inputs its services ask of the person, and whether each is given. */
  readonly inputs: readonly InputRow[];
  /**
   * For a declared service: a key connect did not write is kept where this account's copy goes,
   * so nothing uses its credential yet. Signing it in again, saying replace, writes it.
   */
  readonly keptElsewhere?: true;
  /**
   * For a declared service: this account's sign-in or key did not begin on connect's page here, so
   * nothing uses its credential until it is signed in again from this page.
   */
  readonly signInAgain?: true;
  /** Not signed in on this page: made the default, it needs that before a copy moves to it. */
  readonly signInFirst?: true;
  /**
   * For a declared copy kept only on the person's allow: nothing of this account is copied until
   * they allow it on the Allow page, at `url`; without one, only from the tailnet.
   */
  readonly review?: { readonly url?: string };
  readonly reviewUnknown?: true;
}

/** Who an account is at the service, when the service said: never connect's placeholder. */
export const knownWho = (row: AccountRow): string | undefined =>
  row.whoUnknown === true ? undefined : readable(row.who);

/** One secret of the person's a service's requests may carry, for one account. */
export interface InputRow {
  readonly service: string;
  readonly serviceName: string;
  readonly name: string;
  readonly label: string;
  readonly kind: "text" | "file";
  /** Forgotten by connect after the first request that carried it succeeded. */
  readonly once: boolean;
  readonly given: boolean;
}

/** Where a person gets something a sign-in asks for: an https page, what to do there, or both. */
export interface GetItRow {
  readonly url?: string;
  readonly how?: string;
}

/** A plain field the key form asks beside the key, such as a 1Password vault's name. */
export interface KeyFieldRow {
  readonly name: string;
  readonly label: string;
  readonly default?: string;
  /** Where the person finds it. */
  readonly from?: GetItRow;
}

/** A key service whose key is given on the page: its site and plain fields, when it has them. */
export interface KeyHere {
  readonly service: string;
  readonly site?: string;
  readonly fields?: readonly KeyFieldRow[];
  readonly labels?: ServiceEntry["key_labels"];
  /** Where the key is made. */
  readonly keyFrom?: GetItRow;
  /** Where the person finds the site's address. */
  readonly siteFrom?: GetItRow;
  /** A key the person saved on the page before and never connected: connected in one step. */
  readonly saved?: boolean;
  /** A key saved here before that connect will not send for this service: give it again. */
  readonly savedUnusable?: boolean;
}

/**
 * A service whoever runs the engine declared, for a worker that does not register with connect: no
 * worker's or secret's name, only how its row is drawn.
 */
export interface DeclaredRow {
  /** Whether the worker it belongs to runs on the server now; unknown when connect could not ask. */
  readonly owner: "running" | "not_running" | "unknown";
  /** key: accounts connect keeps and checks; one_time: a key given once, with no account. */
  readonly kind: "key" | "one_time";
  /** Who reads the copy: its worker, nothing in iii, or no copy is kept. */
  readonly readers: "owner" | "none" | "no_copy";
  /** A key connect did not write is kept where the copy goes: a paste asks before replacing it. */
  readonly keptElsewhere: boolean;
  /** For a one_time key: when it was given. */
  readonly givenAt?: string;
  /** Connect cannot keep it current now (its declaration was refused, or did not read). */
  readonly held?: true;
  /** The one account its copy is for, when the declaration names it. */
  readonly copyAccount?: string;
  /** Its copy has one name and follows the suite's default. */
  readonly oneCopy?: true;
  /** The service whose logo the row wears, when its declaration names one the page has. */
  readonly logo?: string;
  /**
   * A key connect may not read is kept where the copy's one name goes: no paste can replace it
   * until whoever runs the server removes it.
   */
  readonly keptUnreadable?: true;
  /** The store could not say what is kept where the copy's one name goes: a paste is tried as usual. */
  readonly keptUnknown?: true;
}

/** What the app form takes, the client secret as pasted. */
export interface AppInput {
  readonly name: string;
  readonly clientId: string;
  readonly clientRef?: string;
  readonly secret?: string;
  readonly site?: string;
  readonly makeDefault?: true;
}

export interface AppRedirects {
  readonly siteFrom?: GetItRow;
  readonly redirect: string;
  readonly next?: string;
  readonly recorded?: string;
  readonly changed?: true;
  readonly from?: GetItRow;
  readonly site?: string;
}

export interface OAuthApp {
  readonly firstSignIns?: ClientEntry["first_sign_ins"];
  /** The validated host or label. redirects.site is the form prompt. */
  readonly site?: string | undefined;
  readonly ref: string;
  readonly clientId: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly accounts: readonly string[];
  readonly secretSet: boolean;
  readonly redirects: AppRedirects;
  readonly usable: boolean;
}

/** A service whose copy follows the suite's default account. */
export interface Follower {
  readonly id: string;
  readonly name: string;
  /** Whether it can be connected now: not one that waits for something the row cannot give. */
  readonly canConnect: boolean;
  /** Another key is kept under its name, so no switch writes it or takes it away. */
  readonly taken: boolean;
  /**
   * For a copy kept only on the person's Allow: whether the default account has it now
   * (`allowed`), or it still waits for that account. A switch ends the Allow at once.
   */
  readonly onAllow?: "allowed" | "waits";
}

export interface SuiteRow {
  /** Its services whose copy has one name that follows the default account. */
  readonly followsDefault?: readonly Follower[];
  readonly providerTab?: true;
  readonly clients?: readonly OAuthApp[];
  /** Separate sign-ins on this row, each keeping its own accounts and actions. */
  readonly otherWays?: readonly SuiteRow[];
  readonly alternative?: true;
  readonly id: string;
  readonly name: string;
  readonly takes: ServiceEntry["takes"];
  readonly services: readonly { readonly id: string; readonly name: string }[];
  readonly accounts: readonly AccountRow[];
  /**
   * Connects the first account, or another one: always a sign-in the page starts, never connect's
   * own page of every service. A suite that asks for its address first (asksSite) is started with
   * the address the person gave in the row.
   */
  readonly connect: Action;
  /**
   * For a sign-in whose address is each account's own (AWS's start address, a GitLab or Zendesk
   * site): what the row asks for before it starts, and the region beside it where there is one.
   */
  readonly asksSite?: {
    readonly name: string;
    readonly kind?: ServiceEntry["site_kind"];
    readonly example?: string;
    readonly region?: string;
  };
  /** Whether another account can be named here (a sign-in that asks the console nothing more). */
  readonly canName: boolean;
  /**
   * The OAuth app nobody can sign in without, while the instance has none: where the app sends
   * people back, to register at the service, and the site it belongs to when apps are per site.
   */
  readonly needsApp?: AppRedirects;
  /** Active and planned callbacks shared by configured clients. */
  readonly givenApp?: AppRedirects;
  /** Register another client or supply one instead of automatic registration. */
  readonly newApp?: AppRedirects;
  /**
   * Why nobody can connect it yet and what it waits for: the row offers no form while it is set.
   */
  readonly notYet?: string;
  /**
   * A key service whose key can be given here, with its site when it has one: what the site is
   * called, such as "Plex server address".
   */
  readonly keyHere?: KeyHere;
  /** The worker that reads this suite's key itself (auth.read_by owner), named on each account. */
  readonly readBy?: string;
  /**
   * For a sign-in as a device of another company's account: whose, such as Amazon. The button
   * says Sign in with Amazon, and an account that needs it says Sign in again.
   */
  readonly signInWith?: string;
  /**
   * An account signed in elsewhere can be brought in here: the suite signs in with an OAuth app the
   * instance was given, the one an imported refresh token must have been issued to, and what its
   * site is called when apps are per site.
   */
  readonly importHere?:
    | { readonly clientId: string; readonly site?: never }
    | { readonly site: string; readonly clientId?: never };
  /**
   * For a suite used through a site's own pages: why its sign-in cannot start now, in connect's
   * words (connect::accounts::web-can-sign-in). The row offers no sign-in while it is set.
   */
  readonly cannotStart?: WebBlock;
  readonly webOptions?: WebOptions;
  /** For a service whoever runs the engine declared: how its row is drawn. */
  readonly declared?: DeclaredRow;
}

/**
 * The service a web suite's sign-in is asked for (connect::accounts::web-sign-in): the one its
 * Connect starts, or none for a suite of any other kind.
 */
export const webServiceOf = (suite: SuiteRow): string | undefined =>
  suite.takes === "web" && suite.connect.kind === "sign-in"
    ? suite.connect.input.service
    : undefined;

/** The service a suite's sign-in through a consent page starts with, when it has one. */
export const signInServiceOf = (suite: SuiteRow): string | undefined =>
  suite.takes === "sign_in" && suite.connect.kind === "sign-in"
    ? suite.connect.input.service
    : undefined;

/** A writable copy of a read-only shape, filled one field at a time. */
export type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** The sign-in a click starts, for a new account or one already there; never a link to connect's page. */
export const actionFor = (
  service: ServiceEntry,
  account?: string,
  site?: string
): Action => {
  const input: Mutable<SignInInput> = { service: service.id };
  if (account !== undefined) {
    input.account = account;
  }
  if (site !== undefined) {
    input.site = site;
  }
  return { input, kind: "sign-in" };
};

// Reconnect can only renew a service already enabled on this account.
// Starting a different service is a separate Turn on action.
const againOf = (
  account: Account,
  enabled: ServiceEntry | undefined
): Action | undefined => {
  if (enabled === undefined) {
    return;
  }
  const action = actionFor(enabled, account.account, account.site);
  return { ...action, input: { ...action.input, again: true } };
};

/** A saved sign-in to retry, only while its service is still listed and may start. */
export const retryable = (
  retry: Action | undefined,
  services: readonly ServiceEntry[]
): Action | undefined =>
  retry !== undefined &&
  services.some(
    (member) => member.id === retry.input.service && canConnect(member)
  )
    ? retry
    : undefined;

const accountRow = (
  account: Account,
  members: readonly ServiceEntry[],
  peers: readonly Account[]
): AccountRow => {
  const on = members.filter((member) => account.services.includes(member.id));
  const firstOn = on.find(canConnect);
  const waiting = notYetOf(on);
  const note = account.reason ?? waiting ?? account.last_error;
  const row: Mutable<AccountRow> = {
    account: account.account,
    again: againOf(account, firstOn),
    isDefault: account.default,
    labels: account.labels,
    ...accountNames(
      account,
      members[0]?.suite_name ?? "Account",
      members,
      peers
    ),
    needsPerson: account.status === "needs_sign_in",
    siteBlocked: account.site_blocked === true,
    ...(note === undefined ? {} : { note }),
    on: on.map((member) => member.name),
    services: on.map((member) => member.id),
    turnOn: members
      .filter(
        (member) =>
          account.site_blocked !== true &&
          canConnect(member) &&
          !account.services.includes(member.id)
      )
      .map((member) => ({
        action: actionFor(member, account.account, account.site),
        name: member.name,
        service: member.id,
      })),
    unchecked: account.key_unchecked === true,
    details: Object.entries(account.fields ?? {}).map(([name, value]) => ({
      label:
        members
          .flatMap((member) => member.fields ?? [])
          .find((field) => field.name === name)?.label ?? name,
      value,
    })),
    inputs: on.flatMap((member) =>
      (member.inputs ?? []).map((input) => ({
        given: (account.inputs ?? []).includes(`${member.id}:${input.name}`),
        kind: input.kind,
        label: input.label,
        name: input.name,
        once: input.once === true,
        service: member.id,
        serviceName: member.name,
      }))
    ),
  };
  if (waiting !== undefined) {
    row.renewalBlocked = true;
  }
  if (account.delivers === true) {
    row.delivers = true;
  }
  if (account.delivery_pending === true) {
    row.deliveryPending = true;
    const copied = members.filter(
      (member) => member.declared?.one_copy === true
    );
    // While one of them is on, the next check finishes the switch by itself.
    if (
      copied.length > 0 &&
      copied.every((member) => !account.services.includes(member.id))
    ) {
      row.switchNeeds = copied.flatMap((member) =>
        canConnect(member) ? [member.name] : []
      );
    }
  }
  return row;
};

/** Site-scoped apps are offered only after the person gives the site, or on its own account. */
export const clientsAt = (suite: SuiteRow, site?: string) => {
  const address = site?.trim().toLowerCase();
  // A site form owns its picker. Do not also offer a suite-wide choice above it.
  if (
    suite.asksSite !== undefined &&
    (address === undefined || address === "")
  ) {
    return [];
  }
  return (
    suite.clients?.filter(
      (client) =>
        client.usable && (client.site === undefined || client.site === address)
    ) ?? []
  );
};

export const importClientId = (suite: SuiteRow, site: string) =>
  suite.importHere?.clientId ??
  clientsAt(suite, site).find((app) => app.isDefault)?.clientId;

/**
 * The services a suite's row is drawn from: those of the worker that owns the suite (the owner of
 * the service named like the suite, or the worker named like it), or every service when no worker
 * does, as for a suite several workers share.
 */
const ownServices = (
  sorted: readonly ServiceEntry[],
  suite: string
): readonly ServiceEntry[] => {
  const owner =
    sorted.find((member) => member.id === suite)?.owner ??
    (sorted.some((member) => member.owner === suite) ? suite : undefined);
  const own =
    owner === undefined
      ? sorted
      : sorted.filter((member) => member.owner === owner);
  return own.length === 0 ? sorted : own;
};

/** A key service's form: its site, its plain fields, and where each thing comes from. */
const keyHereOf = (first: ServiceEntry): KeyHere => {
  const keyHere: Mutable<KeyHere> = { service: first.id };
  if (first.key_labels !== undefined) {
    keyHere.labels = first.key_labels;
  }
  if (first.site !== undefined) {
    keyHere.site = first.site;
  }
  if (first.fields !== undefined && first.fields.length > 0) {
    const from = first.connecting?.fields_from ?? {};
    keyHere.fields = first.fields.map((field): KeyFieldRow => {
      const found = from[field.name];
      return found === undefined ? field : { ...field, from: found };
    });
  }
  if (first.connecting?.key_from !== undefined) {
    keyHere.keyFrom = first.connecting.key_from;
  }
  if (first.connecting?.site_from !== undefined) {
    keyHere.siteFrom = first.connecting.site_from;
  }
  if (first.saved_key === true) {
    keyHere.saved = true;
  }
  if (first.saved_key_unusable === true) {
    keyHere.savedUnusable = true;
  }
  return keyHere;
};

/** A declared service's row, as connect::services::list says it. */
const declaredRowOf = (
  given: NonNullable<ServiceEntry["declared"]>
): DeclaredRow => {
  const row: Mutable<DeclaredRow> = {
    keptElsewhere: given.kept_elsewhere === true,
    kind: given.kind,
    owner: given.owner,
    readers: given.readers,
  };
  if (given.given_at !== undefined) {
    row.givenAt = given.given_at;
  }
  if (given.held === true) {
    row.held = true;
  }
  if (given.one_copy === true) {
    row.oneCopy = true;
  }
  if (given.copy_account !== undefined) {
    row.copyAccount = given.copy_account;
  }
  if (given.logo !== undefined) {
    row.logo = given.logo;
  }
  if (given.kept_unreadable === true) {
    row.keptUnreadable = true;
  }
  if (given.kept_unknown === true) {
    row.keptUnknown = true;
  }
  return row;
};

/**
 * An account with the service whose copy no reconnect of its own can free, when there is one:
 * `waiting` has those that wait on a key kept there, and `isOn` says which connect lists as on.
 */
const blockedRow = (
  row: AccountRow,
  members: readonly ServiceEntry[],
  waiting: readonly ServiceEntry[],
  byKey: boolean,
  isOn: (member: ServiceEntry) => boolean
): AccountRow => {
  // Names connect may not read: one declared for this account, whose service it has on, and those
  // a pending switch may wait for.
  const unreadable = members.filter(
    (member) => member.declared?.kept_unreadable === true
  );
  const own = unreadable.find(
    (member) => member.declared?.copy_account === row.account && isOn(member)
  );
  const switching = unreadable.filter(
    (member) =>
      row.deliveryPending === true && member.declared?.one_copy === true
  );
  // A switch that waits for a service to be turned on needs only one whose name is free. A key
  // turns on all that can take it now, a stuck one too.
  const stuck = new Set(switching.map((member) => member.name));
  const needs = row.switchNeeds?.filter((name) => !stuck.has(name));
  const noneFree = needs?.length === 0;
  const reached =
    needs !== undefined && (byKey || noneFree)
      ? switching.find(canConnect)
      : undefined;
  const blocked =
    waiting[0] ??
    own ??
    switching.find(isOn) ??
    reached ??
    (noneFree ? switching[0] : undefined);
  const waits = needs === undefined ? row : { ...row, switchNeeds: needs };
  return blocked === undefined
    ? waits
    : { ...waits, copyBlocked: blocked.name };
};

/** Whether a sign-in of this account at a service would meet a key kept under its copy's name. */
const isBlockedFor = (row: AccountRow, member: ServiceEntry): boolean =>
  row.keptAt?.includes(member.id) === true ||
  member.declared?.kept_unreadable === true;

/**
 * Where an account to be signed in again here goes: to a service it has on that no other key
 * blocks, when there is one. That sign-in needs no answer about a key, and writes its copy at
 * once; the row asks about the one that is blocked afterwards.
 */
const againAt = (
  row: AccountRow,
  account: Account | undefined,
  members: readonly ServiceEntry[]
): Action | undefined => {
  const isBlocked = (member: ServiceEntry) => isBlockedFor(row, member);
  const goes = members.find((member) => member.id === row.again?.input.service);
  const free = members.find(
    (member) =>
      account?.services.includes(member.id) === true &&
      !isBlocked(member) &&
      canConnect(member)
  );
  return account === undefined ||
    free === undefined ||
    goes === undefined ||
    !isBlocked(goes)
    ? row.again
    : againOf(account, free);
};

/**
 * An account whose sign-in ran out, sent to a service it has on that no other key blocks, when
 * there is one. It asks about the blocked one once it is signed in.
 */
const freeAgain = (
  row: AccountRow,
  account: Account | undefined,
  members: readonly ServiceEntry[]
): AccountRow | undefined => {
  if (!row.needsPerson || members[0]?.takes === "key") {
    return undefined;
  }
  const again = againAt(row, account, members);
  const goes = members.find((member) => member.id === again?.input.service);
  return goes === undefined || isBlockedFor(row, goes)
    ? undefined
    : { ...row, again };
};

/** The services with a copy of this account's own that the person has allowed for it. */
const ownAllowedOf = (
  members: readonly ServiceEntry[],
  account: Account | undefined,
  label: string
): readonly string[] =>
  members.flatMap(({ declared, id, name }) =>
    declared?.on_allow === true &&
    declared.one_copy !== true &&
    (declared.copy_account ?? label) === label &&
    account?.services.includes(id) === true &&
    declared.not_allowed_accounts?.includes(label) !== true
      ? [name]
      : []
  );

/**
 * The Allow a copy of this account waits for. The Allow page takes only a service the account has
 * on, so one that is off, which `members` has only as the first, is turned on before it: named
 * here for a copy of its own, and with the others for one that follows the default (copyNeedsOf).
 */
const allowOf = (
  members: readonly ServiceEntry[],
  account: Account | undefined,
  label: string
) => {
  const waits = members.flatMap((member) => {
    const review = member.declared?.review_accounts?.find(
      (each) => each.account === label
    );
    const isOn = account === undefined || account.services.includes(member.id);
    return review === undefined ? [] : [{ isOn, member, review }];
  });
  // One left off while another copy of the account is kept is off on purpose.
  const keepsOne = members.some(
    (member) =>
      account?.services.includes(member.id) === true &&
      member.declared?.readers !== "no_copy"
  );
  return {
    needs: keepsOne
      ? undefined
      : waits.find(
          ({ isOn, member }) => !isOn && member.declared?.one_copy !== true
        )?.member.name,
    ownAllowed: ownAllowedOf(members, account, label),
    review: waits.find(({ isOn }) => isOn)?.review,
  };
};

/**
 * An account of a declared sign-in with what its copies wait on the person for. Any service of the
 * sign-in the account has on may be the one that waits; `members` has the one the row is drawn
 * from first.
 */
const waitingRow = (
  drawnRow: AccountRow,
  account: Account | undefined,
  members: readonly ServiceEntry[]
): AccountRow => {
  const lists = (names: readonly string[] | undefined) =>
    names?.includes(drawnRow.account) === true;
  const kept = members.filter((member) =>
    lists(member.declared?.kept_elsewhere_accounts)
  );
  // Known whatever else the row waits for: signing in to one of these, or turning it on, asks to
  // replace its key. An account to be signed in again here is listed as that alone, for a name
  // that is its own.
  const keptAt = members.flatMap((member) =>
    kept.includes(member) ||
    (member.declared?.kept_elsewhere === true &&
      lists(member.declared.sign_in_again_accounts))
      ? [member.id]
      : []
  );
  const row: Mutable<AccountRow> = { ...drawnRow };
  if (keptAt.length > 0) {
    row.keptAt = keptAt;
  }
  if (
    members.some((member) =>
      lists(member.declared?.sign_in_before_switch_accounts)
    )
  ) {
    row.signInFirst = true;
  }
  const on = members.filter(
    (member, index) =>
      member.declared !== undefined &&
      (index === 0 || (account?.services ?? []).includes(member.id))
  );
  const namedIn = (
    list: "review_unknown_accounts" | "sign_in_again_accounts"
  ) =>
    on.find((member) => (member.declared?.[list] ?? []).includes(row.account));
  if (namedIn("sign_in_again_accounts") !== undefined) {
    return { ...row, again: againAt(row, account, members), signInAgain: true };
  }
  const { needs, ownAllowed, review } = allowOf(on, account, row.account);
  if (ownAllowed.length > 0) {
    row.ownAllowed = ownAllowed;
  }
  if (needs !== undefined) {
    row.copyNeeds = [needs];
  }
  const unknown = namedIn("review_unknown_accounts") !== undefined;
  if (review !== undefined && !unknown) {
    return {
      ...row,
      review: review.url === undefined ? {} : { url: review.url },
    };
  }
  // An approval that could not be checked says nothing of a copy another service waits with.
  const withUnknown = (seen: AccountRow): AccountRow =>
    unknown ? { ...seen, reviewUnknown: true } : seen;
  const free = freeAgain(row, account, members);
  if (free !== undefined) {
    return withUnknown(free);
  }
  const [drawn] = members;
  const byKey = drawn?.takes === "key";
  // A copy is kept for a service the account has on. One that is off is turned on first, which a
  // key pasted for the service the row is drawn from does by itself.
  const isOn = (member: ServiceEntry) =>
    account === undefined || account.services.includes(member.id);
  const has = (member: ServiceEntry) =>
    isOn(member) || (byKey && member === drawn);
  const waiting = kept.filter(has);
  // Reconnect replaces the key of the very service it blocks. A pasted key always goes to the
  // service the row is drawn from, which says whose it is, so it replaces only that one's.
  // While the row offers nothing (reconnectPlace), nothing here says to reconnect.
  const offers =
    drawn?.declared?.held !== true && drawn?.declared?.kept_unreadable !== true;
  const replaceable = waiting.find(
    (member) => offers && (byKey ? member === drawn : canConnect(member))
  );
  if (replaceable !== undefined) {
    const again =
      account === undefined || row.again === undefined
        ? row.again
        : againOf(account, replaceable);
    return withUnknown({ ...row, again, keptElsewhere: true });
  }
  return withUnknown(blockedRow(row, members, waiting, byKey, isOn));
};

/** How a service's copy follows the suite's default account, which is `account` now. */
const followerOf = (
  member: ServiceEntry,
  account: string | undefined
): Follower => {
  const { declared, id, name } = member;
  const follower: Follower = {
    canConnect: canConnect(member),
    id,
    name,
    taken:
      declared?.kept_elsewhere === true || declared?.kept_unreadable === true,
  };
  if (declared?.on_allow !== true) {
    return follower;
  }
  const waits =
    account === undefined ||
    declared.not_allowed_accounts?.includes(account) === true;
  return { ...follower, onAllow: waits ? "waits" : "allowed" };
};

/**
 * What the default account has to turn on before any copy can follow it: set only while it has none
 * of those services on, and another account has one, or the row is drawn from one. A copy that
 * ended with a switch, or went with a removed account, leaves nothing kept that would say so.
 */
const copyNeedsOf = (
  follows: readonly ServiceEntry[],
  drawn: ServiceEntry,
  peers: readonly Account[]
): readonly string[] | undefined => {
  const chosen = peers.find((peer) => peer.default);
  const isOn = (member: ServiceEntry, account: Account) =>
    account.services.includes(member.id);
  if (
    chosen === undefined ||
    follows.some((member) => isOn(member, chosen)) ||
    !follows.some(
      (member) => member === drawn || peers.some((peer) => isOn(member, peer))
    )
  ) {
    return undefined;
  }
  return follows.flatMap((member) => (canConnect(member) ? [member.name] : []));
};

/** What a suite whose copies follow its default account shows of them. */
const followingOf = (
  accounts: readonly AccountRow[],
  follows: readonly ServiceEntry[],
  drawn: ServiceEntry,
  peers: readonly Account[]
): Pick<SuiteRow, "accounts" | "followsDefault"> => {
  const chosen = peers.find((peer) => peer.default)?.account;
  const copyNeeds = copyNeedsOf(follows, drawn, peers);
  return {
    accounts:
      copyNeeds === undefined
        ? accounts
        : accounts.map((account) =>
            account.isDefault ? { ...account, copyNeeds } : account
          ),
    followsDefault: follows.map((member) => followerOf(member, chosen)),
  };
};

/**
 * The suites to show, by name, each with its accounts: the default first, then by name. A web
 * suite that is not ready says why its sign-in cannot start now.
 */
export const signInsOf = (
  services: readonly ServiceEntry[],
  accounts: (typeof listAccounts.output.Type)["accounts"],
  clients: readonly ClientEntry[] = [],
  readiness?: WebReadiness
): readonly SuiteRow[] => {
  const regular = accounts.filter(isServiceAccount);
  // Managed MCP accounts have their own actions and never use a suite's sign-in or key form.
  const bySuite = Map.groupBy(
    services.filter(({ takes }) => takes !== "mcp_client"),
    (service) => service.suite
  );
  const apps = Map.groupBy(clients, (client) => client.suite);
  return [...bySuite.entries()]
    .map(([id, members]): SuiteRow | undefined => {
      const sorted = members.toSorted((a, b) => a.name.localeCompare(b.name));
      // The row's forms, links and sign-in come from the suite's own worker's services only: a
      // service another worker put in the suite is listed, never the one the row is drawn from.
      const own = ownServices(sorted, id);
      const first = own.find(canConnect) ?? own[0];
      if (first === undefined) {
        return undefined;
      }
      const peers = regular.filter((account) => account.service === id);
      const row: Mutable<SuiteRow> = {
        accounts: peers
          .toSorted(
            (a, b) =>
              Number(b.default) - Number(a.default) ||
              a.account.localeCompare(b.account)
          )
          .map((account) => accountRow(account, sorted, peers)),
        ...appOf(apps.get(id), first, own),
        canName: first.takes !== "key",
        connect: actionFor(first),
        id,
        name: first.suite_name,
        services: sorted.map(({ id: service, name }) => ({
          id: service,
          name,
        })),
        takes: first.takes,
      };
      const follows = own.filter(
        (member) => member.declared?.one_copy === true
      );
      if (follows.length > 0) {
        Object.assign(row, followingOf(row.accounts, follows, first, peers));
      }
      if (row.needsApp !== undefined) {
        row.accounts = row.accounts.map((account) => ({
          ...account,
          again: undefined,
          turnOn: [],
        }));
      }
      const notYet = notYetOf(own);
      if (notYet !== undefined) {
        row.notYet = notYet;
        row.accounts = row.accounts.map((account) => ({
          ...account,
          turnOn: [],
        }));
      }
      if (first.takes === "key") {
        row.keyHere = keyHereOf(first);
        // Turning a service on is a sign-in, which connect refuses for a key: a new key pasted in
        // the row turns on the suite's services that take it.
        row.accounts = row.accounts.map((account) => ({
          ...account,
          turnOn: [],
        }));
      } else if (first.site !== undefined) {
        const asks: Mutable<NonNullable<SuiteRow["asksSite"]>> = {
          name: first.site,
        };
        if (first.site_kind !== undefined) {
          asks.kind = first.site_kind;
        }
        if (first.site_example !== undefined) {
          asks.example = first.site_example;
        }
        if (first.site_region !== undefined) {
          asks.region = first.site_region;
        }
        row.asksSite = asks;
      }
      if (first.read_by_owner !== undefined) {
        row.readBy = first.read_by_owner;
      }
      if (first.sign_in_with !== undefined) {
        row.signInWith = first.sign_in_with;
      }
      if (first.declared !== undefined) {
        row.declared = declaredRowOf(first.declared);
        const others = own.filter((member) => member !== first);
        row.accounts = row.accounts.map((account) =>
          waitingRow(
            account,
            peers.find((peer) => peer.account === account.account),
            [first, ...others]
          )
        );
      }
      // A web sign-in that cannot start now: why, and nothing on the row that would start one.
      const site = readiness?.get(id);
      if (site !== undefined && "options" in site) {
        row.webOptions = site.options;
      } else if (first.takes === "web" && readiness !== undefined) {
        row.cannotStart = site ?? {
          message: "Checking whether sign-in is available.",
        };
        row.accounts = row.accounts.map((account) => ({
          ...account,
          turnOn: [],
        }));
      }
      return row;
    })
    .filter((suite): suite is SuiteRow => suite !== undefined)
    .toSorted((a, b) => a.name.localeCompare(b.name));
};

/**
 * Group only after building each sign-in. The service named by part_of is the recommendation,
 * even when another sorts first. Connect checks the two belong to the same worker. Never fold
 * another suite into a shared sign-in or turn its services on with the wrong account.
 */
export const suitesOf = (
  services: readonly ServiceEntry[],
  accounts: (typeof listAccounts.output.Type)["accounts"],
  clients: readonly ClientEntry[] = [],
  readiness?: WebReadiness
): readonly SuiteRow[] => {
  const rows = signInsOf(services, accounts, clients, readiness);
  const byService = new Map(services.map((service) => [service.id, service]));
  const parentOf = new Map<string, string>();
  for (const row of rows) {
    const [only] = row.services;
    if (only === undefined || row.services.length !== 1) {
      continue;
    }
    const parent = byService.get(only.id)?.connecting?.part_of;
    const target = parent === undefined ? undefined : byService.get(parent);
    if (
      target !== undefined &&
      target.takes !== "mcp_client" &&
      target.suite !== row.id &&
      target.connecting?.part_of === undefined
    ) {
      parentOf.set(row.id, target.suite);
    }
  }
  const ways = Map.groupBy(rows, (row) => parentOf.get(row.id));
  return rows
    .filter((row) => !parentOf.has(row.id))
    .map((row) => {
      const otherWays = ways.get(row.id);
      return otherWays === undefined
        ? row
        : {
            ...row,
            otherWays: otherWays.map((way) => ({
              ...way,
              alternative: true as const,
            })),
          };
    });
};

/** A name as connect would take it: lowercase letters, digits and dashes, 32 at most. */
export const tidyName = (given: string): string =>
  given
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 32);

/** Labels typed with commas between, as connect takes them (side project is side-project), each once. */
export const labelsOf = (typed: string): readonly string[] => [
  ...new Set(typed.split(",").map(tidyName).filter(Boolean)),
];

/**
 * The name a secret given on the page is kept under in iii's secrets worker, as the console's
 * secrets field takes it (an environment variable's name): GOOGLE_CLIENT_SECRET, NOTES_MAIN_KEY.
 */
export const secretName = (...parts: readonly string[]): string =>
  parts
    .join("_")
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]+/gu, "_")
    .replaceAll(/^_+|_+$/gu, "");
