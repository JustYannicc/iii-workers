// What the page shows, as plain data: the services connect offers now, grouped by the sign-in they
// share (a suite), each with its accounts, their state, the one action each offers, and what the
// suite still needs before anyone can connect it (an OAuth app the instance has not been given). Stored
// descriptions without a running worker stay separate, even in a suite that still has a sign-in.
import { canConnect, notYetOf } from "../../src/connection-status.ts";
import type {
  listAccounts,
  listClients,
  listServices,
  signIn,
  signInTab,
} from "../../src/contracts.ts";
import { IDENTITY_CENTER_REGIONS } from "../../src/identity-center-regions.ts";
import { freeName } from "../../src/own-label.ts";
import {
  accountNames,
  accountsAtApp,
  appNamesOf,
  readable,
} from "./account-name.ts";
import type { AccountEnd } from "./ends-words.ts";
import { appOf } from "./oauth-client-rows.ts";
import type { Installation, PageAccount, ToolInUse } from "./page-lists.ts";
import type { WebBlock, WebOptions, WebReadiness } from "./web-readiness.ts";

/** An account as connect lists it, or as the page kept it from the person's last visit. */
export type Account = Omit<PageAccount, "sign_in_url"> & {
  /** Never kept: the page signs in by its own calls and reads no address from here. */
  readonly sign_in_url?: string;
  /**
   * Kept from the last visit, when a sign-in of it was open or unconfirmed, it waited for the
   * person's Allow, or it was being removed: nothing says how it is.
   */
  readonly unsaid?: true;
};

/** What connect lists: an account, or a sign-in that a worker manages through its own steps. */
type ListedAccount =
  | Account
  | (typeof listAccounts.output.Type)["accounts"][number];

const isAccount = (row: ListedAccount): row is Account =>
  row.services !== undefined;

/** One service connect offers: an entry of what connect::services::list returns. */
export type ServiceEntry = Omit<
  (typeof listServices.output.Type)["services"][number],
  "sign_in_url"
> & {
  /** Never kept, as an account's. */
  readonly sign_in_url?: string;
};

export type Unserved = NonNullable<
  (typeof listServices.output.Type)["unserved"]
>[number];

/** What connect::accounts::sign-in takes, and what the person chose of a suite's services. */
export type SignInInput = typeof signIn.input.Type &
  Pick<typeof signInTab.input.Type, "left_out" | "services">;

/** One sign-in's OAuth app, as connect::clients::list says. */
export type ClientEntry = (typeof listClients.output.Type)["clients"][number];

/** What the page shows: the services a person can connect now, every account, and the apps. */
export interface Snapshot {
  readonly unavailable?: readonly Installation[];
  readonly unserved?: readonly Unserved[];
  readonly services: readonly ServiceEntry[];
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
  /** The person saw where `first` goes before pressing the button: nothing more is asked. */
  readonly confirmed?: true;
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
  /**
   * Asks for that consent once this has started, so that a tab opens in the click and what is sent
   * counts as sending from the click on: none when connect gives none, or the person cancelled.
   */
  readonly consent?: () => Promise<string | undefined>;
}

export interface TurnOn {
  readonly service: string;
  readonly name: string;
  readonly action: Action;
}

/** One service of a suite as the checklist shows it before a sign-in. */
export interface ServiceChoice {
  readonly id: string;
  readonly name: string;
  readonly about?: string;
  /** Which accounts can use it, when not every one can. */
  readonly limitedTo?: string;
  /** What may keep it from working though it is on. */
  readonly knownLimit?: string;
  /** The workers besides its own that may send as its accounts. */
  readonly alsoSentBy?: readonly string[];
  /** Why it does not start ticked. */
  readonly untickedBecause?: string;
  /** A host outside the provider's own the account's access would go to. */
  readonly sendsTo?: string;
  /** It comes from a worker the suite is not of: which, and the one service it could use. */
  readonly addedBy?: NonNullable<ServiceEntry["added_by"]>;
  /** The mail domains whose accounts can never use it. */
  readonly notFor?: readonly string[];
  /** Something may be planned with it, which connect is asked about before it is turned off. */
  readonly asksBeforeOff?: true;
  /** The provider is asked for it on a page of its own, in the same press: what it is, and why. */
  readonly apart?: {
    readonly suite: string;
    readonly name: string;
    readonly because: string;
    /** It belongs to the account and has no row: what the account's row says once it has ended. */
    readonly ended?: string;
  };
  /** Turning it on asks for the one with `ended` too, on an account that has that one. */
  readonly agentTools?: true;
}

/** An account's website sign-in that waits for the person in a tab of iii's browser. */
export interface OpenSignInRow {
  readonly service: string;
  readonly tab?: string;
  /**
   * Its id, by which Cancel has connect end it, and with it an account it made. None from a connect
   * from before such ids: then nothing here ends it.
   */
  readonly id?: string;
  /** This page's person said they are signed in, and the site is being asked. */
  readonly checking?: true;
  /** Starts it over, for a tab that no longer works: the open one ends. */
  readonly over?: Action;
}

type SavedWay = Exclude<Account["agents_way"], "unknown" | undefined>;
type ListedWay = NonNullable<Account["agents_tools"]> &
  Pick<
    SavedWay,
    | "account_id"
    | "agents_after_untick"
    | "without_tool"
    | "went_back"
    | "older"
  > & {
    readonly agents_use: SavedWay["agents_use"] | "unknown";
  };

const agentsChoice = (
  { account_id, agents_tools, agents_way, service }: Account,
  services: readonly ServiceEntry[]
): Pick<AccountRow, "agentsWay" | "agentsWayUnavailable"> => {
  if (agents_way === "unknown") {
    return account_id === undefined
      ? { agentsWayUnavailable: true }
      : {
          agentsWay: {
            account_id,
            agents_use: "unknown",
            ready: agents_tools?.ready === true,
            agents_after_untick: "by_date",
            without_tool: "undecided",
          },
        };
  }
  if (account_id === undefined || agents_tools === undefined) {
    return {};
  }
  const saved = agents_way;
  // Only an account still on tools has a switched_off flag. For a return to the
  // ordinary sign-in the service list says whether signing in again is offered.
  const off =
    saved?.agents_use === "api" &&
    !agents_tools.ready &&
    !services.some(
      ({ apart }) => apart?.with === service && apart.ended !== undefined
    );
  return {
    agentsWay: {
      ...agents_tools,
      ...(off && { switched_off: true as const }),
      account_id,
      agents_use: saved?.agents_use ?? "api",
      agents_after_untick: saved?.agents_after_untick ?? "by_date",
      without_tool: saved?.without_tool ?? "undecided",
      ...(saved?.went_back !== undefined && { went_back: saved.went_back }),
      ...(saved?.older !== undefined && { older: saved.older }),
    },
  };
};

export interface AccountRow {
  /** The choice the page may show for this account, even after its sign-in for agents ends. */
  readonly agentsWay?: ListedWay;
  readonly agentsWayUnavailable?: true;
  /** For a suite with a checklist: its services by id, on, left out by the person, or withheld. */
  readonly choice?: {
    readonly on: readonly string[];
    readonly leftOut: readonly string[];
    readonly withheld: readonly string[];
    /** Those this account can never use. */
    readonly cannot: readonly string[];
    /** The person's sign-ins kept apart from this one: what each is called, and what it has on. */
    readonly apart?: readonly {
      readonly name: string;
      readonly on: readonly string[];
    }[];
  };
  /** What belongs to this account has ended, while the account itself still works (apart.ended). */
  readonly partEnded?: { readonly said: string; readonly renew: Action };
  /** The name the person gave the account with Rename; its stored name stays. */
  readonly title?: string;
  readonly displayName?: string | undefined;
  readonly serviceName?: string;
  /**
   * For an account that would be called like its service, since nobody named it and the service said
   * no name: what its own line calls it instead, and since when it is there, to tell it by.
   */
  readonly nameless?: {
    readonly addedAt: string;
    readonly name: string;
    /** What its line calls it on a console of one's own: its service's name. */
    readonly service: string;
  };
  /** Its email or phone number, where one is known (account-name.ts's emailOf). */
  readonly email?: string | undefined;
  /** The site it is at, for a service with one for each account. */
  readonly place?: string;
  readonly account: string;
  /** For a website that belongs to an app: the app's account it was signed in for. */
  readonly appAccount?: string;
  /**
   * For a website that belongs to an app: no link ties it to an account of the app, so connect starts
   * no sign-in for it any more. What it says of that, and what to do instead.
   */
  readonly untied?: string;
  /** For a website that belongs to an app: who the app's accounts are (account-name.ts). */
  readonly appNames?: readonly string[];
  /** When it was first connected, which no other account of the name shares. */
  readonly connectedAt: string;
  /** connect says that its removal goes on. */
  readonly removing?: true;
  /**
   * Whether the person chose the name: until then it is connect's tag (main, or a label taken from
   * whom the service says it is), which the page does not show as a name.
   */
  readonly named: boolean;
  readonly fromEmail?: boolean;
  /** Words the person put on it, such as personal or work. */
  readonly labels: readonly string[];
  /** When its sign-in or key ends, where connect knows. */
  readonly ends?: AccountEnd;
  /** The address given with its key: Replace key and Reconnect start from it. */
  readonly keySite?: string;
  /** The address and plain fields given with its key, each with what the form called it. */
  readonly details: readonly {
    readonly label: string;
    readonly value: string;
  }[];
  /** The command-line tools that use it, each with whether it last answered as this account. */
  readonly tools?: readonly Pick<ToolInUse, "name" | "works">[];
  /** The item of the person's password vault whose key an agent connected it with. */
  readonly vaultItem?: string;
  /** Who it is at the service: an email, a user name. Not shown while `whoUnknown`. */
  readonly who: string;
  /**
   * The service says nobody's name for its key (connect's identity_unknown): `who` is connect's own
   * placeholder, so the row shows the account's name alone.
   */
  readonly whoUnknown?: boolean;
  /** What shows that it works, while it needs nobody (connect's proof); absent, nothing does. */
  readonly proof?: Account["proof"];
  /** Connect asks no more by itself, since each check costs something. */
  readonly checkEnded?: true;
  /** When its service last answered a real call with this sign-in or key. */
  readonly provedAt?: string;
  /**
   * When that was, where it can be said. A record from before connect kept it, whose last check
   * missed, is known to have worked only when it was connected: nobody last checked it then.
   */
  readonly seenAt?: string;
  readonly isDefault: boolean;
  readonly deliveryPending?: true;
  /** A copy of the account's own isn't there yet, though connect tried. */
  readonly copyMissing?: true;
  /**
   * The services with a copy a pending switch waits for, while the account has none of them on:
   * the names of those the person can turn on now.
   */
  readonly switchNeeds?: readonly string[];
  /** A service whose copy waits on a key kept there that this page cannot replace for it. */
  readonly copyBlocked?: string;
  /** Connect refuses its sign-in while that key is kept there. */
  readonly keptUnreadable?: true;
  /** Every service whose copy for this account waits on a key connect did not write. */
  readonly keptAt?: readonly string[];
  readonly needsPerson: boolean;
  readonly siteBlocked?: boolean;
  /**
   * Its website sign-in waits for the person in a tab of iii's browser: the service they say they
   * are signed in for, and the tab, when connect knows it. While it is set no other sign-in of the
   * account is offered, which would end this one.
   */
  readonly openSignIn?: OpenSignInRow;
  /**
   * The person signed in and it could not be confirmed: the service its row checks that sign-in
   * for, or discards it for (connect::accounts::web-check and web-discard).
   */
  readonly unconfirmed?: { readonly service: string };
  /**
   * The sign-in web-sessions keeps of it because the site did not confirm it, whether or not the
   * account works without it: the service it is asked about or dropped for, and whether it is being
   * asked about now.
   */
  readonly kept?: {
    readonly checking?: true;
    readonly service: string;
    /** When it was kept, which tells it from one kept later. */
    readonly since: string;
  };
  /** Every service this account has on is waiting to allow sign-in. */
  readonly renewalBlocked?: true;
  /** What connect told of it, for the line that says what is wrong (look.ts's noteOf). */
  readonly told?: {
    readonly account: Account;
    readonly service: ServiceEntry;
    /** Why none of its services can be connected yet. */
    readonly waiting?: string;
  };
  /** Its services whose API is switched off at the provider, by name, and the page that switches them on. */
  readonly apisOff?: {
    readonly names: readonly string[];
    readonly url?: string;
  };
  /** The version iii's browser last started the program its key licenses with, and a newer one. */
  readonly program?: NonNullable<Account["program"]>;
  /** Which trouble it has, where connect knows it by name. */
  readonly trouble?: NonNullable<Account["trouble"]>;
  /** Nothing is said of how it is until this visit's list is there. */
  readonly unsaid?: true;
  /** Its sign-in is not offered for the moment, while one of the row is being checked. */
  readonly settling?: true;
  /** Enabled service ids stay on the row while a website sign-in hides the earlier status. */
  readonly onIds?: readonly string[];
  /** The names of the suite's services it has on. */
  readonly on: readonly string[];
  readonly again: Action | undefined;
  readonly turnOn: readonly TurnOn[];
  /** The inputs its services may ask of the person, and whether each is given or wanted now. */
  readonly inputs: readonly InputRow[];
  /** Those that are saved, of the services it has turned off too; absent when none is. */
  readonly saved?: readonly InputRow[];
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
  /**
   * For a declared copy kept only on the person's allow: nothing of this account is copied until
   * they allow it on the Allow page, at `url`; without one, only from the tailnet.
   */
  readonly review?: { readonly url?: string };
  readonly reviewUnknown?: true;
  /**
   * For a declared service: the part of iii its sign-in is for, which doesn't use it though the
   * service takes it.
   */
  readonly notUsedBy?: string;
  /** For a declared service: connect still finds out whether that part uses its sign-in. */
  readonly useChecking?: true;
  /** What becomes of the copies kept for another account once this one is made the default. */
  readonly switchStops?: SwitchStops;
}

/** The services, by name, whose copy a switch of the default takes from the account that has it. */
export interface SwitchStops {
  /** Turned on for the chosen account, and used again once the person allows it for that one. */
  readonly untilAllowed: readonly string[];
  /** Not turned on for the chosen account, whose switch takes these at once or with the next. */
  readonly notOn: readonly string[];
  /** Not turned on either, and left with the account that has it, renewed no more. */
  readonly notOnYetKept: readonly string[];
  /** Turned on, and left the same way until the chosen account is signed in. */
  readonly untilSignedIn: readonly string[];
  /** Those whose Allow ends, which switching back does not bring back. */
  readonly allowsEnded: readonly string[];
  /** The chosen account was signed in somewhere other than this page, which moves no copy to it. */
  readonly fromElsewhere?: true;
}

/** Who an account is at the service, when the service said: never connect's placeholder. */
export const knownWho = (
  row: Pick<AccountRow, "who" | "whoUnknown">
): string | undefined =>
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
  /** What it is for and who needs it, when its service says. */
  readonly purpose?: string;
  /** What the requests that carry it do ("create a user"), when its service says. */
  readonly does?: readonly string[];
  /** Its service cannot work without it: asked for from the start. */
  readonly always?: true;
  /**
   * A request was refused for want of it and the person has not given it since; `doing` is what that
   * request does ("create a user"), when its service says.
   */
  readonly asked?: { readonly doing?: string };
  /** What it is, in words that go into a sentence: "a new password", "password". */
  readonly called?: { readonly last: string; readonly needed: string };
  /**
   * Its worker asked for it before a request needs it, and the person may have given it for whom it
   * is for; `until` is when that is over. The account works all the while.
   */
  readonly ahead?: {
    readonly for?: { readonly id: string; readonly name: string };
    readonly given?: true;
    readonly refused?: true;
    readonly until: string;
  };
}

/** An input its service cannot work without, not given yet. */
const lacking = (input: InputRow): boolean =>
  input.always === true && !input.given;

/** Whether an account cannot work until the person gives an input. */
export const lacksInput = (row: AccountRow): boolean =>
  row.inputs.some(lacking);

/** An input the row asks for now: one a refused request wants, or one its service cannot do without. */
export const wantedNow = (input: InputRow): boolean =>
  input.asked !== undefined || lacking(input);

/** An input a worker asked for ahead and the person has not given yet: a line of its own, no fault. */
export const askedAhead = (input: InputRow): boolean =>
  input.ahead !== undefined && input.ahead.given !== true;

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
  /** What the user that goes with the key is called, such as "Email address". */
  readonly user?: string;
  readonly siteKind?: ServiceEntry["site_kind"];
  readonly siteExample?: string;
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
  /** For a one_time key: what is kept there cannot be this key. */
  readonly keptUnlike?: true;
  /** For a one_time key: when it was given. */
  readonly givenAt?: string;
  /** Connect cannot keep it current now (its declaration was refused, or did not read). */
  readonly held?: true;
  /** The one account its copy is for, when the declaration names it. */
  readonly copyAccount?: string;
  /** Its copy has one name and follows the suite's default. */
  readonly oneCopy?: true;
  /** Its copy is kept only on the person's Allow. */
  readonly onAllow?: true;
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

/** What the key form hands the page: the key as pasted, and the site and fields when it asks for them. */
export interface KeyInput {
  /** The key as pasted; left out, the key saved on the page before and never connected. */
  readonly key?: string;
  readonly user?: string;
  readonly site?: string;
  /** The plain fields beside the key, by name. */
  readonly fields?: Readonly<Record<string, string>>;
  /** For a declared service: the consent connect gave, after the person's yes, to replace a key kept where its copy goes. */
  readonly replace?: string;
  /**
   * Asks for that consent once this has started, so that a tab opens in the click and what is sent
   * counts as sending from the click on: none when connect gives none, or the person cancelled.
   */
  readonly consent?: () => Promise<string | undefined>;
  /** The account whose key this replaces (Replace key on its row). */
  readonly account?: string;
}

/** What the app form takes, the client secret as pasted. */
export interface AppInput {
  readonly name: string;
  readonly clientId: string;
  readonly clientRef?: string;
  readonly secret?: string;
  readonly site?: string;
  readonly makeDefault?: true;
  readonly agents?:
    | { readonly clientId: string; readonly secret?: string }
    | "remove";
}

export interface AppRedirects {
  readonly siteFrom?: GetItRow;
  readonly redirect: string;
  /**
   * `newUrl` opens the form for a new app filled in; `url` is where the apps there are stand, and
   * `redirectIn` the way through an app's settings to where the redirect address goes.
   */
  readonly from?: GetItRow & {
    readonly newUrl?: string;
    /** An app here is made without a client secret, so none is asked for. */
    readonly noSecret?: true;
    readonly redirectIn?: string;
  };
  readonly site?: string;
  /** The sites there are, when they are known: picked from a list. */
  readonly siteOptions?: ServiceEntry["site_options"];
  /** What a site has to look like, checked before anything is sent. */
  readonly siteKind?: ServiceEntry["site_kind"];
  readonly siteExample?: string;
}

export interface OAuthApp {
  /** The validated host or label. redirects.site is the form prompt. */
  readonly site?: string | undefined;
  readonly ref: string;
  readonly clientId: string;
  /** On a stream or a shared screen: it is an email or a phone number, and nobody may read it. */
  readonly hidesClientId?: true;
  readonly name: string;
  /** On a stream or a shared screen: what stands for a name nobody may read there (app-names.ts). */
  readonly standIn?: string;
  readonly isDefault: boolean;
  readonly accounts: readonly string[];
  readonly secretSet: boolean;
  /** Its second client, for agents, where it may have one: how that is made, and what is set. */
  readonly agents?: {
    readonly clientId?: string;
    readonly hidesClientId?: true;
    readonly how: string;
    readonly secretSet: boolean;
  };
  /** It has no secret and needs none: its service makes apps without one. */
  readonly needsNoSecret?: true;
  readonly redirects: AppRedirects;
  readonly usable: boolean;
  /**
   * It has an account, and connect knows of no other address it was given beside: likely the
   * service allows the address, which only the service knows.
   */
  readonly knowsAddress?: true;
}

export interface SuiteRow {
  /** The console is on a stream or a shared screen: its accounts go by names without a detail. */
  readonly live?: true;
  /** Kept apart from another suite, whose row is where an account is added (src/apart.ts). */
  readonly apart?: true;
  /** The name of that other row, where the OAuth app both use is set up. */
  readonly appSetupOn?: string;
  /**
   * The services one consent can cover, for the person to choose from: only where the suite signs
   * in at a provider that is asked per service and has several.
   */
  readonly choices?: readonly ServiceChoice[];
  readonly providerTab?: true;
  readonly clients?: readonly OAuthApp[];
  /** Separate sign-ins on this row, each keeping its own accounts and actions. */
  readonly otherWays?: readonly SuiteRow[];
  readonly id: string;
  readonly name: string;
  readonly takes: ServiceEntry["takes"];
  /** Using a key of one of its services shows that the key works. */
  readonly shownByUse?: true;
  /** What one check of its accounts costs, where none is free. */
  readonly checkCosts?: string;
  readonly services: readonly {
    readonly id: string;
    readonly name: string;
    readonly alsoSentBy?: readonly string[];
    readonly plansUrl?: string;
  }[];
  readonly accounts: readonly AccountRow[];
  /** What connect says to call another account, where a name the page cannot see is taken. */
  readonly nextAccount?: string;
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
    readonly options?: ServiceEntry["site_options"];
    readonly region?: string;
    /** The regions there are, to pick from. */
    readonly regions?: typeof IDENTITY_CENTER_REGIONS;
  };
  /**
   * The OAuth app nobody can sign in without, while the instance has none: where the app sends
   * people back, to register at the service, and the site it belongs to when apps are per site.
   */
  readonly needsApp?: AppRedirects;
  /** Whether each account needs an OAuth app of its own, as where an app belongs to one workspace. */
  readonly appPerAccount?: true;
  /** Active and planned callbacks shared by configured clients. */
  readonly givenApp?: AppRedirects;
  /** Register another client or supply one instead of automatic registration. */
  readonly newApp?: AppRedirects;
  /**
   * Why nobody can connect it yet and what it waits for: the row offers no form while it is set.
   */
  readonly notYet?: string;
  /** What it is for beside the service it belongs to, in words that follow "For". */
  readonly adds?: string;
  /** What of it works without an account, whether it does now, and what an account adds. */
  readonly without?: NonNullable<ServiceEntry["without"]> & {
    readonly adds: string;
  };
  /**
   * A key service whose key can be given here, with its site when it has one: what the site is
   * called, such as "Plex server address".
   */
  readonly keyHere?: KeyHere;
  /** The worker that reads this suite's key itself (auth.read_by owner): nothing else can. */
  readonly readBy?: string;
  /**
   * For a sign-in as a device of another company's account: whose, such as Amazon. The button
   * says Sign in with Amazon, and an account that needs it says Sign in again.
   */
  readonly signInWith?: string;
  /** The sign-in lets iii act as the person everywhere on the service. */
  readonly actsAsPerson?: ServiceEntry["acts_as_person"];
  /** Removing an account also ends its sign-in at the provider. */
  readonly removalEnds?: true;
  /** The person approves its sign-in with a code, which the row shows: no tab of connect's opens. */
  readonly byCode?: true;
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

/**
 * The name of an account beside the suite's own: one of connect's, which the page never shows. The
 * person renames the account once it is there.
 */
export const anotherLabel = ({ accounts, nextAccount }: SuiteRow): string =>
  // The two lists are read apart, so the name connect gave may be on the page by now.
  freeName(
    accounts.map((row) => row.account),
    nextAccount
  );

/** The sign-in that adds an account beside the suite's own. */
export const anotherAction = (suite: SuiteRow): Action => ({
  ...suite.connect,
  input: { ...suite.connect.input, account: anotherLabel(suite) },
});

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

const inputRow = (
  account: Account,
  member: ServiceEntry,
  input: NonNullable<ServiceEntry["inputs"]>[number]
): InputRow => {
  const key = `${member.id}:${input.name}`;
  const row: Mutable<InputRow> = {
    given:
      (account.inputs ?? []).includes(key) ||
      account.inputs_ahead?.find((each) => each.input === key)?.given === true,
    kind: input.kind,
    label: input.label,
    name: input.name,
    once: input.once === true,
    service: member.id,
    serviceName: member.name,
  };
  if (input.purpose !== undefined) {
    row.purpose = input.purpose;
  }
  if (input.does !== undefined) {
    row.does = input.does;
  }
  if (input.needed === "always") {
    row.always = true;
  }
  const asked = account.inputs_asked?.find((each) => each.input === key);
  if (asked !== undefined) {
    row.asked = asked.doing === undefined ? {} : { doing: asked.doing };
  }
  if (input.called !== undefined) {
    row.called = input.called;
  }
  const ahead = account.inputs_ahead?.find((each) => each.input === key);
  if (ahead !== undefined) {
    const { input: _key, ...rest } = ahead;
    row.ahead = rest;
  }
  return row;
};

const inputRows = (
  account: Account,
  members: readonly ServiceEntry[]
): readonly InputRow[] =>
  members.flatMap((member) =>
    (member.inputs ?? []).map((input) => inputRow(account, member, input))
  );

/** An account whose website sign-in is open: nothing beside it starts another or speaks of before. */
const withOpenSignIn = (row: AccountRow, account: Account): AccountRow => {
  const [service] = account.services;
  if (account.signing_in === undefined || service === undefined) {
    return row;
  }
  const {
    again: over,
    kept: _kept,
    told: _before,
    unconfirmed: _unconfirmed,
    ...rest
  } = row;
  const { id, tab } = account.signing_in;
  const open: Mutable<OpenSignInRow> = { service };
  if (id !== undefined) {
    open.id = id;
  }
  if (tab !== undefined) {
    open.tab = tab;
  }
  if (over !== undefined) {
    open.over = over;
  }
  return { ...rest, again: undefined, openSignIn: open };
};
/**
 * Whether an account is shown as connected: a real call to its service went through, and nothing
 * since said otherwise. A service that is merely away takes nothing back.
 */
export const proven = ({
  proof,
  provedAt,
}: Pick<AccountRow, "proof" | "provedAt">): boolean =>
  proof === "proved" || (proof === "unreachable" && provedAt !== undefined);

/**
 * What an account's row takes of its proof. A connect from before proofs answers none: the account
 * then reads as that connect meant it, connected but for a key it says nothing has checked.
 */
const proofOf = (
  account: Account
): Pick<AccountRow, "proof" | "provedAt" | "seenAt"> => {
  const { checked_at: checkedAt, connected_at: connectedAt } = account;
  if (account.proof === undefined) {
    if (account.key_unchecked === true) {
      return { proof: "none" };
    }
    if (account.check_pending !== true) {
      return { proof: "proved" };
    }
    return checkedAt === undefined
      ? { proof: "unreachable", provedAt: connectedAt }
      : { proof: "unreachable", provedAt: checkedAt, seenAt: checkedAt };
  }
  const { proof, proved_at: provedAt } = account;
  if (provedAt === undefined) {
    return { proof };
  }
  // An app without its secret renews nothing: its account still works, but nothing was checked since.
  const maybeNever =
    proof !== "proved" || account.trouble === "app_secret_missing";
  return maybeNever && provedAt === connectedAt
    ? { proof, provedAt }
    : { proof, provedAt, seenAt: provedAt };
};

const checkEndedOf = (account: Account): Pick<AccountRow, "checkEnded"> =>
  account.check_ended === true ? { checkEnded: true } : {};

/** Whether an account's check failed for a reason that stays until somebody acts. */
export const failsUntilFixed = ({
  proof,
}: Pick<AccountRow, "proof">): boolean =>
  proof === "refused" || proof === "unpaid";

/**
 * What was given beside an account's key: its address, by which two accounts of one name at two
 * addresses are told apart, and its plain fields.
 */
const givenWithKey = (
  account: Account,
  members: readonly ServiceEntry[]
): Pick<AccountRow, "details" | "keySite"> => {
  const fields = members.flatMap((member) => member.fields ?? []);
  const details = Object.entries(account.fields ?? {}).map(([name, value]) => ({
    label: fields.find((field) => field.name === name)?.label ?? name,
    value,
  }));
  const label = members.find((member) => member.takes === "key")?.site;
  return label === undefined || account.site === undefined
    ? { details }
    : {
        details: [{ label, value: account.site }, ...details],
        keySite: account.site,
      };
};

/** What an account's row says of how it is, taken away: its name and what it is for stay. */
const withoutState = (row: AccountRow): AccountRow => {
  const {
    checkEnded: _ended,
    copyMissing: _missing,
    deliveryPending: _pending,
    notUsedBy: _unused,
    useChecking: _checking,
    proof: _proof,
    provedAt: _proved,
    seenAt: _seen,
    told: _told,
    trouble: _trouble,
    ...rest
  } = row;
  return { ...rest, inputs: [], needsPerson: false, unsaid: true };
};

/** What there is of a website sign-in the site did not confirm, and the service asked about it. */
const notConfirmed = (
  row: Mutable<AccountRow>,
  { kept_sign_in: kept, not_confirmed: isUnconfirmed }: Account,
  on: ServiceEntry | undefined
): void => {
  if (on === undefined) {
    return;
  }
  const service = on.id;
  if (isUnconfirmed === true) {
    row.unconfirmed = { service };
  }
  if (kept !== undefined) {
    const { since } = kept;
    row.kept =
      kept.checking === true
        ? { checking: true, service, since }
        : { service, since };
  }
};

/** Notes the part of iii that a sign-in is for and that doesn't use it. */
const noteUnused = (
  row: Mutable<AccountRow>,
  account: Account,
  members: readonly ServiceEntry[]
): void => {
  if (
    account.not_used_by !== undefined &&
    // One that is stopped, or can't be told of, is no fault of its setup: its row says that instead.
    !members.some(
      ({ declared, id }) =>
        id === account.not_used_service &&
        declared !== undefined &&
        (declared.owner !== "running" || declared.held === true)
    )
  ) {
    row.notUsedBy = account.not_used_by;
  }
  if (account.use_checking === true) {
    row.useChecking = true;
  }
};

/** Notes a copy connect could not write yet, and what the default's switch waits for. */
const notePending = (
  row: Mutable<AccountRow>,
  account: Account,
  members: readonly ServiceEntry[]
): void => {
  if (account.delivery_pending !== true) {
    return;
  }
  const copied = members.filter((member) => member.declared?.one_copy === true);
  if (copied.length === 0 || !account.default) {
    row.copyMissing = true;
    return;
  }
  row.deliveryPending = true;
  // While one of them is on, the next check finishes the switch by itself.
  if (copied.every((member) => !account.services.includes(member.id))) {
    row.switchNeeds = copied.flatMap((member) =>
      canConnect(member) ? [member.name] : []
    );
  }
};

const accountRow = (
  account: Account,
  members: readonly ServiceEntry[],
  peers: readonly Account[],
  atApp: readonly Account[]
): AccountRow => {
  const on = members.filter((member) => account.services.includes(member.id));
  const firstOn = on.find(canConnect);
  const waiting = notYetOf(on);
  const [first] = members;
  const row: Mutable<AccountRow> = {
    account: account.account,
    again: againOf(account, firstOn),
    connectedAt: account.connected_at,
    isDefault: account.default,
    labels: account.labels,
    ...accountNames(
      account,
      members[0]?.suite_name ?? "Account",
      members,
      peers,
      atApp
    ),
    ...proofOf(account),
    ...checkEndedOf(account),
    needsPerson: account.status === "needs_sign_in",
    siteBlocked: account.site_blocked === true,
    on: on.map((member) => member.name),
    onIds: on.map((member) => member.id),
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
    ...givenWithKey(account, members),
    inputs: inputRows(account, on),
  };
  if (account.removing === true) {
    row.removing = true;
  }
  const saved = inputRows(account, members).filter(({ given }) => given);
  if (saved.length > 0) {
    row.saved = saved;
  }
  if (first !== undefined) {
    row.told = {
      account,
      service: first,
      ...(waiting === undefined ? {} : { waiting }),
    };
  }
  if (account.ends !== undefined) {
    row.ends = account.ends;
  }
  if (account.apis_off !== undefined) {
    const { services: off, url } = account.apis_off;
    const names = off.map(
      (id) => members.find((member) => member.id === id)?.name ?? id
    );
    row.apisOff = url === undefined ? { names } : { names, url };
  }
  if (account.trouble !== undefined) {
    row.trouble = account.trouble;
  }
  if (account.program !== undefined) {
    row.program = account.program;
  }
  if (account.title !== undefined) {
    row.title = account.title;
  }
  if (account.site !== undefined) {
    row.place = account.site;
  }
  if (account.app_account !== undefined) {
    row.appAccount = account.app_account;
  }
  noteUnused(row, account, members);
  notConfirmed(row, account, on[0]);
  if (waiting !== undefined) {
    row.renewalBlocked = true;
  }
  notePending(row, account, members);
  return account.unsaid === true ? withoutState(row) : row;
};

/** Why a website's account cannot be signed in again. */
export const NOT_TIED =
  "It isn't tied to an account here, so it can't be signed in again.";

/** What a website or key is for beside the service it belongs to. */
const addsOf = ({ connecting }: ServiceEntry): Pick<SuiteRow, "adds"> =>
  connecting?.adds === undefined ? {} : { adds: connecting.adds };

/** What of the suite works without an account, where one of its worker's own services says so. */
const withoutOf = (own: readonly ServiceEntry[]): Pick<SuiteRow, "without"> => {
  for (const { connecting, without } of own) {
    if (without !== undefined && connecting?.adds !== undefined) {
      return { without: { ...without, adds: connecting.adds } };
    }
  }
  return {};
};

/** The suite's services as a checklist, when one consent can cover several of them. */
const choicesOf = (
  row: SuiteRow,
  members: readonly ServiceEntry[]
): readonly ServiceChoice[] | undefined => {
  // A declared copy may ask its own yes for each service, and a site is asked for in a form of its
  // own: those keep one button per service.
  if (
    row.takes !== "sign_in" ||
    row.providerTab !== true ||
    members.some(
      (member) => member.declared !== undefined || member.site !== undefined
    )
  ) {
    return undefined;
  }
  const offered = members.flatMap((member) => {
    if (!canConnect(member)) {
      return [];
    }
    const choice: Mutable<ServiceChoice> = { id: member.id, name: member.name };
    if (member.about !== undefined) {
      choice.about = member.about;
    }
    if (member.limited_to !== undefined) {
      choice.limitedTo = member.limited_to;
    }
    if (member.known_limit !== undefined) {
      choice.knownLimit = member.known_limit;
    }
    if (member.also_sent_by !== undefined) {
      choice.alsoSentBy = member.also_sent_by;
    }
    if (member.unticked_because !== undefined) {
      choice.untickedBecause = member.unticked_because;
    }
    if (member.sends_to !== undefined) {
      choice.sendsTo = member.sends_to;
    }
    if (member.added_by !== undefined) {
      choice.addedBy = member.added_by;
    }
    if (member.not_for !== undefined) {
      choice.notFor = member.not_for;
    }
    if (member.asks_before_off === true) {
      choice.asksBeforeOff = true;
    }
    if (member.agent_tools === true) {
      choice.agentTools = true;
    }
    if (member.apart !== undefined && member.suite !== row.id) {
      const apart: Mutable<NonNullable<ServiceChoice["apart"]>> = {
        because: member.apart.because,
        name: member.suite_name,
        suite: member.suite,
      };
      if (member.apart.ended !== undefined) {
        apart.ended = member.apart.ended;
      }
      choice.apart = apart;
    }
    return [choice];
  });
  return offered.length > 1 ? offered : undefined;
};

/** Whether any of these apps has a client for agents. */
const haveAgents = (clients: SuiteRow["clients"] = []): boolean =>
  clients.some(({ agents }) => agents?.clientId !== undefined);

/**
 * What is kept apart from a suite, as its list has it: what needs a client of its own, once an app
 * has one, and for as long as an account has it whatever became of that client.
 */
const offeredBeside = (
  { clients }: SuiteRow,
  beside: readonly ServiceEntry[],
  accounts: readonly Account[]
): readonly ServiceEntry[] =>
  beside.filter(
    ({ apart, suite }) =>
      apart?.ended === undefined ||
      haveAgents(clients) ||
      accounts.some(({ service }) => service === suite)
  );

/** Whether a service of these that is on for an account has tools a sign-in for agents covers. */
const hasCovered = (
  choices: readonly ServiceChoice[],
  own: Account | undefined
): boolean =>
  choices.some(
    ({ agentTools, id }) =>
      agentTools === true && own?.services.includes(id) === true
  );

/** What the row says of a sign-in that belongs to its account and has ended (apart.ended). */
const partEndedOf = (
  row: AccountRow,
  choices: readonly ServiceChoice[],
  beside: readonly ServiceEntry[],
  accounts: readonly Account[],
  own: Account | undefined
): Pick<AccountRow, "partEnded"> => {
  // With nothing on that it covers there is nothing to renew, and nothing it stops.
  const covers = hasCovered(choices, own);
  for (const member of beside) {
    const said = member.apart?.ended;
    const part =
      said === undefined || !covers
        ? undefined
        : accounts.find(
            ({ identity, service, services, status }) =>
              service === member.suite &&
              identity.id === own?.identity.id &&
              services.includes(member.id) &&
              status === "needs_sign_in"
          );
    if (said !== undefined && part !== undefined) {
      return {
        partEnded: { renew: actionFor(member, row.account), said },
      };
    }
  }
  return {};
};

/**
 * An account's row with what is on, left out, off or missing on the one list its suite shows, which
 * holds the services of the suites kept apart from it (`beside`) and the person's accounts there.
 */
const withChoice = (
  row: AccountRow,
  choices: readonly ServiceChoice[],
  beside: readonly ServiceEntry[],
  accounts: readonly Account[],
  own: Account | undefined,
  /** The suite's apps, none where it lacks the one every sign-in needs. */
  apps: SuiteRow["clients"]
): AccountRow => {
  const apart = new Set(beside.map(({ id }) => id));
  const names = new Map(beside.map((each) => [each.suite, each.suite_name]));
  const kept = accounts.flatMap(({ identity, service, services }) => {
    const name = names.get(service);
    return name !== undefined && identity.id === own?.identity.id
      ? [{ name, on: services }]
      : [];
  });
  const on = [
    // One turned on before it was kept apart is on no more: its access is in its own suite.
    ...(own?.services ?? []).filter((service) => !apart.has(service)),
    ...kept.flatMap((each) => each.on),
  ];
  const domain = own?.identity.name.split("@").at(-1)?.toLowerCase() ?? "";
  const cannot = choices.flatMap(({ id, notFor }) =>
    !on.includes(id) &&
    own?.left_out?.includes(id) !== true &&
    (own?.not_for_account?.includes(id) === true ||
      notFor?.includes(domain) === true)
      ? [id]
      : []
  );
  // A row that offers nothing now offers none of what is kept apart either.
  const isOffering = apps !== undefined && row.siteBlocked !== true;
  // What belongs to the account is offered where it works: with something on that it covers, and
  // through the account's own app, whose client for agents it needs.
  const partWorks =
    hasCovered(choices, own) &&
    haveAgents(
      apps?.filter(({ accounts: bound }) => bound.includes(row.account))
    );
  const offered = isOffering
    ? beside.filter(({ apart: kind }) => kind?.ended === undefined || partWorks)
    : [];
  return {
    ...row,
    ...partEndedOf(row, choices, beside, accounts, own),
    choice: {
      apart: kept,
      cannot,
      leftOut: own?.left_out ?? [],
      on,
      withheld: (own?.withheld ?? []).filter(
        (id) => !on.includes(id) && !cannot.includes(id)
      ),
    },
    turnOn: [
      ...row.turnOn,
      ...offered.flatMap((member) =>
        canConnect(member) && !on.includes(member.id)
          ? [
              {
                action: actionFor(member, row.account),
                name: member.name,
                service: member.id,
              },
            ]
          : []
      ),
    ],
  };
};

/** The site a first sign-in goes to without asking: the one its only app was given for. */
export const givenSite = (suite: SuiteRow): string | undefined => {
  if (suite.asksSite === undefined || suite.asksSite.region !== undefined) {
    return undefined;
  }
  const [only, another] = suite.clients?.filter(({ usable }) => usable) ?? [];
  return another === undefined ? only?.site : undefined;
};

/**
 * Whether saving an app is a suite's very start, so its first sign-in follows from the same press.
 * With an account, an older app or a key kept for a declared service there is something to ask
 * first: which account, an address that moved, or a key to replace.
 */
export const startsWithApp = (suite: SuiteRow): boolean =>
  suite.accounts.length === 0 &&
  suite.clients === undefined &&
  suite.declared === undefined;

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
  if (first.key_user !== undefined) {
    keyHere.user = first.key_user;
  }
  if (first.site !== undefined) {
    keyHere.site = first.site;
  }
  if (first.site_kind !== undefined) {
    keyHere.siteKind = first.site_kind;
  }
  if (first.site_example !== undefined) {
    keyHere.siteExample = first.site_example;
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
  if (given.on_allow === true) {
    row.onAllow = true;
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
  if (given.kept_unlike === true) {
    row.keptUnlike = true;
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

/**
 * What stops when an account becomes the default: of the copies that follow the default and are
 * kept for another account now, those that do not move to this one by themselves. One another key
 * is kept for was never connect's to take.
 */
const switchStopsOf = (
  account: Account | undefined,
  members: readonly ServiceEntry[]
): SwitchStops | undefined => {
  const isOn = ({ id }: ServiceEntry) =>
    account?.services.includes(id) === true;
  const follows = members.filter(
    ({ declared }) =>
      declared?.one_copy === true &&
      declared.kept_elsewhere !== true &&
      declared.kept_unreadable !== true
  );
  const onAllow = ({ declared }: ServiceEntry) => declared?.on_allow === true;
  const elsewhere = ({ declared }: ServiceEntry) =>
    declared?.sign_in_to_switch_accounts?.some(
      (each) => each === account?.account
    ) === true;
  // One it has already is renewed no more either while its sign-in began somewhere else.
  const kept = follows.filter(
    (each) =>
      each.declared?.kept_for !== undefined &&
      (each.declared.kept_for !== account?.account ||
        (isOn(each) && !onAllow(each) && elsewhere(each)))
  );
  if (kept.length === 0) {
    return undefined;
  }
  const signedIn = (member: ServiceEntry) =>
    account?.status !== "needs_sign_in" && !elsewhere(member);
  // Once one copy has moved by itself, those left with another account are taken back. Until then
  // all keep the account they have, renewed no more. An Allow ends whatever the others do.
  const moves = follows.some(
    (each) => isOn(each) && !onAllow(each) && signedIn(each)
  );
  const named = (which: (member: ServiceEntry) => boolean) =>
    kept.flatMap((each) => (which(each) ? [each.name] : []));
  const stops: Mutable<SwitchStops> = {
    allowsEnded: named(onAllow),
    notOn: named((each) => !isOn(each) && (onAllow(each) || moves)),
    notOnYetKept: named((each) => !(isOn(each) || onAllow(each) || moves)),
    untilAllowed: named((each) => isOn(each) && onAllow(each)),
    untilSignedIn: named(
      (each) => isOn(each) && !onAllow(each) && !signedIn(each)
    ),
  };
  if (kept.some((each) => isOn(each) && elsewhere(each))) {
    stops.fromElsewhere = true;
  }
  return stops;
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
  // Known whatever else the row waits for: turning one of these on asks to replace its key.
  const kept = members.filter((member) =>
    (member.declared?.kept_elsewhere_accounts ?? []).includes(drawnRow.account)
  );
  const row: Mutable<AccountRow> = { ...drawnRow };
  if (kept.length > 0) {
    row.keptAt = kept.map((member) => member.id);
  }
  // Connect refuses a sign-in for these: none of them is offered.
  const refused = members.filter((member) =>
    (member.declared?.kept_unreadable_accounts ?? []).includes(row.account)
  );
  row.turnOn = row.turnOn.filter(
    (each) => !refused.some(({ id }) => id === each.service)
  );
  const own = refused.find(({ id }) => id === row.again?.input.service);
  if (own !== undefined) {
    return { ...row, copyBlocked: own.name, keptUnreadable: true };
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
    return { ...row, signInAgain: true };
  }
  if (namedIn("review_unknown_accounts") !== undefined) {
    return { ...row, reviewUnknown: true };
  }
  const review = on
    .flatMap((member) => member.declared?.review_accounts ?? [])
    .find((each) => each.account === row.account);
  if (review !== undefined) {
    return {
      ...row,
      review: review.url === undefined ? {} : { url: review.url },
    };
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
  // While the row offers nothing (canReconnect), nothing here says to reconnect.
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
    return { ...row, again, keptElsewhere: true };
  }
  return blockedRow(
    row,
    members,
    [...waiting, ...refused.filter(isOn)],
    byKey,
    isOn
  );
};

const nextAccountOf = ({
  next_account: nextAccount,
}: ServiceEntry): Pick<SuiteRow, "nextAccount"> =>
  nextAccount === undefined ? {} : { nextAccount };

/** The services of a suite share its apps, so one that says an app holds one account says it for all. */
const appPerAccountOf = (
  own: readonly ServiceEntry[]
): Pick<SuiteRow, "appPerAccount"> =>
  own.some(({ connecting }) => connecting?.app_per_account === true)
    ? { appPerAccount: true }
    : {};

/** How a sign-in that is not a consent page goes: another company's account, or a code to approve. */
const deviceWayOf = (first: ServiceEntry): Partial<SuiteRow> => {
  const way: Partial<Mutable<SuiteRow>> = {};
  if (first.sign_in_with !== undefined) {
    way.signInWith = first.sign_in_with;
  }
  if (first.sign_in_by_code === true) {
    way.byCode = true;
  }
  if (first.acts_as_person !== undefined) {
    way.actsAsPerson = first.acts_as_person;
  }
  if (first.removal_ends_sign_in === true) {
    way.removalEnds = true;
  }
  return way;
};

/**
 * The suites to show, by name, each with its accounts: the default first, then by name. A web
 * suite that is not ready says why its sign-in cannot start now.
 */
export const signInsOf = (
  services: readonly ServiceEntry[],
  accounts: readonly ListedAccount[],
  clients: readonly ClientEntry[] = [],
  readiness?: WebReadiness
): readonly SuiteRow[] => {
  const regular = accounts.filter(isAccount);
  // Managed MCP accounts have their own actions and never use a suite's sign-in or key form.
  const bySuite = Map.groupBy(
    services.filter(({ takes }) => takes !== "mcp_client"),
    (service) => service.suite
  );
  const apps = Map.groupBy(clients, (client) => client.suite);
  // Kept apart from another suite, asked for with it in one press: listed there, and a row of its
  // own only once it has an account, whose sign-in may end on its own.
  const besides = (suite: string) =>
    services
      .filter(({ apart, suite: own }) => apart?.with === suite && own !== suite)
      // What belongs to the account itself is no service of the provider's: it stands last.
      .toSorted(
        (a, b) =>
          Number(a.apart?.ended !== undefined) -
          Number(b.apart?.ended !== undefined)
      );
  // A suite kept apart has its app set on the row of the other suite, where that is here.
  const appsOf = (
    id: string,
    first: ServiceEntry,
    own: readonly ServiceEntry[]
  ) => {
    const { with: other = id } = first.apart ?? {};
    const [there] = other === id ? [] : (bySuite.get(other) ?? []);
    if (there === undefined) {
      return appOf(apps.get(other), first, own);
    }
    const kept = { apart: true as const, providerTab: true as const };
    // Named only where that row has the form, as a row says it of itself (look.ts's noteOf).
    const { clients: given, newApp } = appOf(
      apps.get(other),
      there,
      ownServices(bySuite.get(other) ?? [], other)
    );
    return given?.[0] !== undefined || newApp !== undefined
      ? { ...kept, appSetupOn: there.suite_name }
      : kept;
  };
  const shown = new Map(bySuite);
  for (const [id, members] of bySuite) {
    const listed = members.some(
      ({ apart }) => apart !== undefined && bySuite.has(apart.with)
    );
    const isPart = members.some(({ apart }) => apart?.ended !== undefined);
    if (
      isPart ||
      (listed && !regular.some((account) => account.service === id))
    ) {
      shown.delete(id);
    }
  }
  return [...shown.entries()]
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
      const atApp = accountsAtApp(sorted, services, regular);
      const row: Mutable<SuiteRow> = {
        accounts: peers
          .toSorted(
            (a, b) =>
              Number(b.default) - Number(a.default) ||
              a.account.localeCompare(b.account)
          )
          .map((account) =>
            withOpenSignIn(
              {
                ...accountRow(account, sorted, peers, atApp),
                ...agentsChoice(account, services),
                ...appNamesOf(atApp),
              },
              account
            )
          ),
        ...appsOf(id, first, own),
        connect: actionFor(first),
        ...nextAccountOf(first),
        ...appPerAccountOf(own),
        id,
        name: first.suite_name,
        services: sorted.map((member) => {
          const listed: Mutable<SuiteRow["services"][number]> = {
            id: member.id,
            name: member.name,
          };
          if (member.connecting?.plans_url !== undefined) {
            listed.plansUrl = member.connecting.plans_url;
          }
          if (member.also_sent_by !== undefined) {
            listed.alsoSentBy = member.also_sent_by;
          }
          return listed;
        }),
        takes: first.takes,
        ...checksOf(sorted),
        ...addsOf(first),
        ...withoutOf(own),
      };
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
        if (first.site_options !== undefined) {
          asks.options = first.site_options;
        }
        if (first.site_region !== undefined) {
          asks.region = first.site_region;
          asks.regions = IDENTITY_CENTER_REGIONS;
        }
        row.asksSite = asks;
      }
      const beside = offeredBeside(row, besides(id), regular);
      const choices = choicesOf(row, [...sorted, ...beside]);
      if (choices !== undefined) {
        row.choices = choices;
        row.accounts = row.accounts.map((account) =>
          withChoice(
            account,
            choices,
            beside,
            regular,
            peers.find((each) => each.account === account.account),
            row.needsApp === undefined ? (row.clients ?? []) : undefined
          )
        );
      }
      if (first.read_by_owner !== undefined) {
        row.readBy = first.read_by_owner;
      }
      Object.assign(row, deviceWayOf(first));
      if (first.declared !== undefined) {
        row.declared = declaredRowOf(first.declared);
        const others = own.filter((member) => member !== first);
        row.accounts = row.accounts.map((account) => {
          const peer = peers.find((each) => each.account === account.account);
          const waits = waitingRow(account, peer, [first, ...others]);
          const switchStops = switchStopsOf(peer, sorted);
          return switchStops === undefined ? waits : { ...waits, switchStops };
        });
      }
      // A web sign-in that cannot start now: why, and nothing on the row that would start one.
      const site = readiness?.get(id);
      if (site !== undefined && "options" in site) {
        row.webOptions = site.options;
      } else if (first.takes === "web" && readiness !== undefined) {
        row.cannotStart = site ?? {
          checking: true,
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

/** What shows that the row's accounts work: using a key, or a check, and what that costs. */
const checksOf = (
  services: readonly ServiceEntry[]
): Pick<SuiteRow, "checkCosts" | "shownByUse"> => {
  const checks: Mutable<Pick<SuiteRow, "checkCosts" | "shownByUse">> = {};
  if (services.some((service) => service.shown_by_use === true)) {
    checks.shownByUse = true;
  }
  const costs = services.find((service) => service.check_costs !== undefined);
  if (costs?.check_costs !== undefined) {
    checks.checkCosts = costs.check_costs;
  }
  return checks;
};

/** A website's accounts, with those no link ties to an account of its app marked. */
const withUntied = (website: SuiteRow, app: SuiteRow): SuiteRow => {
  // Only a website that belongs to an app is told of the app's accounts.
  if (website.webOptions?.apps === undefined) {
    return website;
  }
  const then =
    app.accounts.length === 0
      ? `Remove it, sign in to ${app.name} first, then to the website from that account.`
      : `Remove it, then sign in from the ${app.name} account it belongs to.`;
  return {
    ...website,
    accounts: website.accounts.map((row) =>
      row.appAccount === undefined
        ? { ...row, untied: `${NOT_TIED} ${then}` }
        : row
    ),
  };
};

/**
 * Group only after building each sign-in. The service named by part_of is the recommendation,
 * even when another sorts first. Connect checks the two belong to the same worker. Never fold
 * another suite into a shared sign-in or turn its services on with the wrong account.
 */
export const suitesOf = (
  services: readonly ServiceEntry[],
  accounts: readonly ListedAccount[],
  clients: readonly ClientEntry[] = [],
  readiness?: WebReadiness,
  /** Whether the console is on a stream or a shared screen: every name on these rows goes by it. */
  live = false
): readonly SuiteRow[] => {
  const made = signInsOf(services, accounts, clients, readiness);
  const rows = live ? made.map((row) => ({ ...row, live })) : made;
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
  const ways = Map.groupBy(
    rows.map((row) => {
      const app = rows.find(({ id }) => id === parentOf.get(row.id));
      return app === undefined ? row : withUntied(row, app);
    }),
    (row) => parentOf.get(row.id)
  );
  return rows
    .filter((row) => !parentOf.has(row.id))
    .map((row) => {
      const otherWays = ways.get(row.id);
      return otherWays === undefined ? row : { ...row, otherWays };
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
