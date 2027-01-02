/* oxlint-disable max-classes-per-file -- the browser, its tab and the way they fail. */
// One private tab of iii's stock browser, as web-sessions needs it. The interface exists so
// tests can stand in for the browser; the only implementation (browser-stock.ts) drives `browser::*`.
import { Context, Effect, Option, Schema } from "effect";
import type { Scope } from "effect";

import type { Cookie } from "./browser-contracts.ts";
import type { Field, Target } from "./contracts.ts";
import type { Area } from "./page-scripts.ts";
import type { Auth, CodeFrom } from "./site-shape.ts";

export type { Cookie } from "./browser-contracts.ts";

export class BrowserFailed extends Schema.TaggedError<BrowserFailed>()(
  "BrowserFailed",
  {
    reason: Schema.String,
    held: Schema.optionalKey(Schema.Literal(true)),
    /**
     * The browser turned the call itself down and gave no code for it, as it does in a tab that is
     * not the caller's. With a code it says something about this moment, such as what the page holds.
     */
    refused: Schema.optionalKey(Schema.Literal(true)),
  }
) {}

export interface Point {
  readonly x: number;
  readonly y: number;
  /** Why a click there would not reach the target: "disabled", "covered by div#cookies". */
  readonly blocked?: string;
}

export type CheckStorage = readonly Extract<Auth, { storage: string }>[];

/** How a JSON call is made from the page. */
export interface FetchOptions {
  /** Sign-in checks read these headers inside the page. */
  readonly checkAuth?: CheckStorage;
  readonly headers?: Readonly<Record<string, string>>;
  readonly kind?: "json" | "bytes";
  readonly limit?: number;
  /** Other origins the page may call, with its cookies (the site's own hosts). */
  readonly allowed?: readonly string[];
  /** Response headers to hand back, such as a token a site sends in one. */
  readonly want?: readonly string[];
}

/**
 * How far a trade for a code came: no address to open (`address`), nobody signed in at the sign-in
 * host (`nobody`), something there the person has to agree to or choose (`consent`), no way back
 * from it (`code`), or the token endpoint, whatever that answered (`token`).
 */
export const TRADE_ENDS = [
  "address",
  "nobody",
  "consent",
  "code",
  "token",
] as const;
export type TradeEnd = (typeof TRADE_ENDS)[number];

/** A JSON call's answer, with the Retry-After a site sends when it limits the caller. */
export interface Answer {
  /** A refused storage header can change while the app is away. Used only to compare it on return. */
  readonly checkDigest?: string;
  readonly status: number;
  readonly body: Schema.Json;
  readonly retryAfter?: string;
  readonly contentType?: string;
  /** The site's bot wall answered instead of the site (Cloudflare's `cf-mitigated: challenge`). */
  readonly challenged?: boolean;
  /** Where a redirect points, absolute; from a page, where the followed redirect ended. */
  readonly location?: string;
  /** A page's fetch followed a redirect to `location`. */
  readonly redirected?: boolean;
  /** A page's fetch met a redirect it did not follow and cannot see. */
  readonly opaque?: boolean;
  /** A JSON call answered with something that is not JSON (a page); its body is not kept. */
  readonly notJson?: boolean;
  /** A download larger than the limit: its bytes were not read. */
  readonly tooLarge?: boolean;
  /** The response headers that were asked for, where present. */
  readonly headers?: Readonly<Record<string, string>>;
  /** How far a trade for a code came; missing for any other call. */
  readonly endedAt?: TradeEnd | undefined;
}

/** A form field as the page has it: what it is, and where its form sends what is typed. */
export interface FieldInfo {
  readonly tag: string;
  readonly type: string;
  /** Where the field's form submits, absolute; undefined when it is in no form. */
  readonly submitsTo?: string;
}

export interface Requested {
  readonly method: string;
  readonly url: string;
  readonly status?: number;
  readonly mimeType?: string;
}

export interface Probe {
  /** The document's own status, in a look with a mode; zero without one or when nobody can tell. */
  readonly status: number;
  readonly origin: string;
  readonly path: string;
  /** The names of the checks that matched something visible. */
  readonly matched: readonly string[];
}

export interface View {
  readonly address: string;
  readonly started: number;
  readonly complete: boolean;
  readonly matched: readonly string[];
}

export const STEP_MS = 20_000;

type Run<A> = Effect.Effect<A, BrowserFailed>;

export interface Tab {
  /** The tab's id at the browser worker. Never leaves web-sessions but for a person's sign-in. */
  readonly id: string;
  /** Whether the browser's own list still has the tab: runs no script, and needs no right to look. */
  readonly listed: Run<boolean>;
  /** Only a completed navigation can establish the destination for a document check. */
  readonly go: (url: string, mode?: "document") => Run<string>;
  /** Read the live address and its document together, only for a fragment step. */
  readonly view: (
    checks: Readonly<Record<string, readonly string[]>>
  ) => Run<View>;
  /** Leave the document for an empty one in this same tab, keeping session storage. */
  readonly leave: Run<void>;
  readonly locate: (
    target: Target,
    select: boolean,
    /** At an act's last look, the button must still read exactly this. */
    button?: string
  ) => Run<Option.Option<Point>>;
  readonly click: (at: Point) => Run<void>;
  readonly type: (text: string) => Run<void>;
  readonly press: (key: string) => Run<void>;
  readonly choose: (target: Target, option: string) => Run<boolean>;
  /**
   * The fields' text or attributes, once or for every item matching `each`. A field named in
   * `single` reads every match, shown or hidden: the one text they all say, else `{ matched: n }`.
   */
  readonly read: (
    each: string | undefined,
    fields: Readonly<Record<string, Field>>,
    single?: readonly string[]
  ) => Run<Schema.Json>;
  readonly fetch: (
    method: string,
    url: string,
    body: unknown,
    options?: FetchOptions
  ) => Run<Answer>;
  /**
   * A GET with a one-use code added to the address, got the way the page gets it: it asks for an
   * address on the sign-in host and opens that in a hidden frame. The code stays in the page.
   */
  readonly trade: (
    code: CodeFrom,
    url: string,
    options?: FetchOptions
  ) => Run<Answer>;
  /** Inspect immediately, wait for a visible account indicator, or read the status of the completed document. */
  readonly probe: (
    checks: Readonly<Record<string, readonly string[]>>,
    mode?: "document" | "indicator"
  ) => Run<Probe>;
  /**
   * What the first element matching `css` is as a form field: its tag, its type, and where its
   * form submits (absolute; the page itself for a form with no action), or none.
   */
  readonly field: (css: string) => Run<Option.Option<FieldInfo>>;
  /** Nothing if the page moved to another origin before the read. */
  readonly storage: (
    area: Area,
    origin: string
  ) => Run<Readonly<Record<string, string>> | undefined>;
  /** Writes into the page's storage only while it is on `origin`; false, writing nothing, otherwise. */
  readonly setStorage: (
    area: Area,
    entries: Readonly<Record<string, string>>,
    origin: string
  ) => Run<boolean>;
  /** Only the declared origin can clear or check the keys. Neither operation returns their values. */
  readonly removeCheckStorage: (
    keys: CheckStorage,
    refused?: string
  ) => Run<boolean | "changed">;
  readonly hasCheckStorage: (keys: CheckStorage) => Run<boolean>;
  /** Cookies for the page and its frames. The caller filters them to the page. */
  readonly cookies: Run<readonly Cookie[]>;
  readonly setCookies: (cookies: readonly Cookie[]) => Run<void>;
  /** What the tab's pages requested: method, address, status and type, never a body. */
  readonly requests: Run<{
    readonly dropped: number;
    readonly entries: readonly Requested[];
  }>;
  /** Waits for a person to press continue in the page; true when they did. */
  readonly handoff: (
    instructions: string,
    timeoutMs: number,
    /** What its button says, where the browser lets a caller name it. */
    label?: string
  ) => Run<boolean>;
  /** Presses continue on the tab's waiting handoff, as its banner does; false when none waits. */
  readonly confirm: Run<boolean>;
}

/** Where a click reaches the target; none while it is absent, disabled or covered. */
export const clickable = (tab: Tab, target: Target) =>
  tab
    .locate(target, false)
    .pipe(Effect.map(Option.filter((at) => at.blocked === undefined)));

export interface BrowserShape {
  /** Whether the browser answers and has a Chromium to run: a sign-in could start now. */
  readonly ready: Run<boolean>;
  /** Whether the running browser takes a proxy per tab; one that does not would ignore it. */
  readonly takesProxy: Run<boolean>;
  /** A private tab with its own cookie jar, closed when the scope ends. */
  readonly open: (options: {
    readonly visible: boolean;
    readonly ttlMs: number;
    /** The proxy all of the tab's traffic leaves through (an egress route's); none: the browser's own network. */
    readonly proxy?: string;
  }) => Effect.Effect<Tab, BrowserFailed, Scope.Scope>;
}

export class Browser extends Context.Service<Browser, BrowserShape>()(
  "web-sessions/Browser"
) {}
