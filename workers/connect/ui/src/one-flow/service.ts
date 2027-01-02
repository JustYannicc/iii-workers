// What the one way to connect an account knows of a service: plain data. Nothing here or in the
// parts that draw it asks which service it is, only what it is given; tests/one-flow.test.ts fails
// when a service's name is written in the page's code.

import { openly } from "../called.ts";
import type { Called } from "../called.ts";
import type { OAuthApp } from "../suites.ts";
import type { AskedFor } from "./ahead.ts";
import type { MenuEntry } from "./flow.ts";
import type { Status } from "./status.ts";

/**
 * How a person signs in. oauth and mcp: at the service, through an OAuth app; key: with a key they
 * paste; website: on the service's own pages; code: by approving a code the dialog shows.
 */
export type Kind = "code" | "key" | "mcp" | "oauth" | "website";

/** Where something is made or found: an https page and what to do there. */
export interface From {
  readonly url?: string;
  readonly how?: string;
}

/** What approves a sign-in by code: the code, and the page it is approved on. */
export interface Code {
  readonly code: string;
  /** That page's address, exactly as connect gave it. */
  readonly link: string;
  /** What to do with the code there: check it is the same, type it in, or only when asked. */
  readonly use: "check" | "enter" | "if_asked";
}

/** One of the ways into a service that has several. */
export interface Way {
  readonly id: string;
  readonly name: string;
  readonly about: string;
}

/** Something asked besides the app or the key, such as the address of the person's own site. */
export interface Asked {
  readonly name: string;
  readonly label: string;
  readonly example?: string;
  readonly default?: string;
  readonly from?: From;
  /** What it has to look like, checked before anything is sent. */
  readonly kind?: "host" | "label";
  /** The values there are, when they are known. */
  readonly options?: readonly {
    readonly label: string;
    /** What else it is found by when typed. */
    readonly names?: readonly string[];
    readonly value: string;
  }[];
  /** Nothing but those values is taken. */
  readonly only?: true;
  /** It may be left empty. */
  readonly optional?: true;
}

/** One thing an account may be used for, which the person can leave out. */
export interface Use {
  readonly id: string;
  readonly name: string;
  /** What to know before ticking it, in a few words. */
  readonly about?: string;
  /** The account has it: taking its tick out turns it off. */
  readonly on?: true;
  /** Its tick stays as it is: it cannot be given now, or is all the account is for. */
  readonly fixed?: "off" | "on";
}

export interface Service {
  readonly id: string;
  readonly name: string;
  readonly kind: Kind;
  readonly asks?: readonly Asked[];
  /** For a key: where it is made, `{site}` standing for the address the person gives. */
  readonly keyFrom?: From;
  /** What the service calls its key, such as "Access token". */
  readonly keyName?: string;
  /** A key was given here before and never connected: an empty field connects that one. */
  readonly keySaved?: true;
  /**
   * For an OAuth app: `newUrl` opens the service's form for a new one with everything filled in that
   * it takes, `url` its list of the apps there are.
   */
  readonly appFrom?: From & {
    readonly newUrl?: string;
    /** An app is made there without a client secret. */
    readonly noSecret?: true;
    /** The way through an app's settings to where the redirect address goes. */
    readonly redirectIn?: string;
  };
  /** Where the service sends people back to after a sign-in. */
  readonly redirect?: string;
  /** It registers an app by itself, so nobody has to make one. */
  readonly automatic?: true;
  /** What it is for beside the service it belongs to: one sentence. */
  readonly adds?: string;
  /** What a new account is for, in words that follow "for": the rest of it works without one. */
  readonly onlyFor?: string;
  /** What stands on its row where no account says it, such as when a key without one was given. */
  readonly note?: string;
  /** Its apps belong to a site each: what the site is, asked before the app. */
  readonly appSite?: Asked;
  /** It signs in through another service's app, which is chosen there. */
  readonly appElsewhere?: true;
  /**
   * Which app this account has is not known here, as when one kept apart from it has the same name
   * and another app: it keeps its own unless the person picks one.
   */
  readonly keepsApp?: true;
  /** Each account needs an app of its own: a new one never starts with an app that has accounts. */
  readonly appPerAccount?: true;
  /** A sign-in from the person's own browser can be brought: the hosts whose cookies it takes. */
  readonly ownBrowser?: readonly string[];
  /** The one request to copy for it, where a page's own holds none of the sign-in. */
  readonly ownLine?: { readonly host: string; readonly name: string };
  /** Nobody can add an app of their own. */
  readonly noNewApp?: true;
  /** The automatic app is all there is: its accounts have no other to change to. */
  readonly onlyAutomatic?: true;
  /** Nothing uses its accounts without naming one, so none of them is the default. */
  readonly noDefault?: true;
  /** Its accounts are still to be read: until then none can be added. */
  readonly unread?: true;
  /** Why no account can be added now: its row says it, and its button is off. */
  readonly blocked?: string;
  /** What an account may be used for, when it is more than one thing. */
  readonly uses?: readonly Use[];
  /** Some of it is on already and stays on here: the account's own menu is where it goes off. */
  readonly offInMenu?: true;
  /** What checking a key costs the account, in the service's words. */
  readonly checkCosts?: string;
  /** What a sign-in gives iii where that is everything: read before every approval. */
  readonly rights?: string;
  /** Whose page approves a code, when it is another company's than the service's own. */
  readonly approver?: string;
  /** Why nobody can sign in right now, in one sentence; `checking` while that is being asked. */
  readonly cannotStart?: { readonly checking?: true; readonly said: string };
  /** The ways in to choose from for a new account, this one among them. */
  readonly ways?: readonly Way[];
}

export interface App {
  readonly ref: string;
  readonly service: string;
  /** What it goes by on the page. */
  readonly name: string;
  /** Its own name, where the page's only stands for it: never drawn, and kept unless another is typed. */
  readonly saved?: string;
  readonly clientId: string;
  /** Nobody may read it now: it is kept unless another is typed. */
  readonly hidesClientId?: true;
  /** The site it was made at, for a service whose apps belong to one. */
  readonly site?: string;
  /** The address it has to allow. */
  readonly redirect: string;
  /** It has an account, and iii knows of no other address it was given beside. */
  readonly knowsRedirect?: true;
  /** It should have a secret, and none is saved. */
  readonly noSecret?: true;
  /** It has none and needs none. */
  readonly needsNoSecret?: true;
  /** Its second client, for agents, where the service's apps may have one: none is set without an id. */
  readonly agents?: OAuthApp["agents"];
  /** An account signs in through it: it cannot be removed, nor become another app. */
  readonly inUse?: true;
  /** What the accounts that sign in through it go by, each with connect's name for it. */
  readonly accounts: readonly (Called & { readonly id: string })[];
  readonly isDefault?: true;
  /** It was made for an address the service no longer signs in at: no sign-in goes through it. */
  readonly outdated?: true;
}

/** A sign-in of an account which its site did not confirm, beside how the account stands. */
export interface KeptSignIn {
  /** The site is being asked about it now. */
  readonly checking?: true;
  /** What is known of it, in a sentence or two. */
  readonly said: string;
  /** It is settled: nothing is left to ask about. */
  readonly settled?: true;
}

export interface Account {
  readonly id: string;
  /**
   * What stands readable for it: what the service calls it, unless the person renamed it; never an
   * email or a phone number.
   */
  readonly name: string;
  /** Where it has an email, a phone number or a name made of one: these are drawn covered. */
  readonly called?: Called;
  /** Nobody named it: its buttons say the service too, since other rows have one called the same. */
  readonly nameless?: true;
  readonly status: Status;
  /** The day it ends, when that is known: one sentence. */
  readonly ends?: string;
  /** The page of the service's that does away with that end. */
  readonly cure?: { readonly button: string; readonly url: string };
  /** The limit its service refused it for, or that is nearly used up: one sentence. */
  readonly left?: string;
  /** Its website is being asked about a sign-in of it: another would take that one's place. */
  readonly checksSignIn?: true;
  /** The sign-in kept beside the one it works with, or what became of it. */
  readonly kept?: KeptSignIn;
  /** What a worker asked the person for ahead, each a line of its own while the account works on. */
  readonly asked?: readonly AskedFor[];
  /** Whether calls that name no account use it. */
  readonly isDefault?: true;
  /** Whether it can be checked now. */
  readonly checks?: true;
  /** The app it signs in through. */
  readonly app?: string;
  /** The site it is at, for a service with one for each account. */
  readonly site?: string;
  readonly leftOut?: readonly string[];
  /** What it could be used for and is not, unless the person left it out: one sentence. */
  readonly off?: string;
  /** The version of the program its key licenses, and a newer one that is out. */
  readonly program?: string;
  /** The way in it uses, where its service has several. */
  readonly through?: Service;
  /** For a website: the account of its app it was signed in for, which its line is part of. */
  readonly partOf?: string;
  /** The websites signed in for it: one account to a person, so they stand on its line. */
  readonly parts?: readonly Account[];
  /** The websites it could be signed in to and is not. */
  readonly offers?: readonly Service[];
  /** What its row says under its name besides its state, such as who it is once it was renamed. */
  readonly about?: readonly string[];
  /** The entries of its menu that cannot work now. With all of them it has neither menu nor button. */
  readonly cannot?: readonly MenuEntry[];
  /** Whether “What it may do” only reports information while the row is locked. */
  readonly readOnlyUses?: boolean;
  /** Why an entry that is off is off, in one short sentence under it. */
  readonly whyNot?: Readonly<Partial<Record<MenuEntry, string>>>;
}

export const calledOf = ({ called, name }: Account): Called =>
  called ?? openly(name);

/** What the person gave before a sign-in starts. */
export interface Given {
  readonly app?: string;
  readonly asked: Readonly<Record<string, string>>;
  readonly key?: string;
  readonly leftOut: readonly string[];
  /** What to add to an account that is there. */
  readonly turnsOn?: readonly string[];
  /** Signs in again only what belongs to the account and has ended. */
  readonly part?: true;
}

/** What the app's form hands on, the secret as pasted. */
export interface AppGiven {
  readonly clientId: string;
  readonly secret: string;
  /** Another name for an app that has one: a new app is named by itself. */
  readonly name?: string;
  /** New accounts sign in through it from now on. */
  readonly makeDefault?: true;
  /** Its client for agents, where something of that was typed, or that it goes. */
  readonly agents?:
    | { readonly clientId: string; readonly secret: string }
    | "remove";
  /** The site it was made at, for a service whose apps belong to one. */
  readonly site?: string;
}

/** The app a service registers by itself, as the list names it. */
export const AUTOMATIC = "automatic";
/** The app the account has, whichever it is. */
export const ITS_OWN = "its-own";

export const signsInWithApp = ({ appElsewhere, kind }: Service): boolean =>
  (kind === "oauth" || kind === "mcp") && appElsewhere !== true;
