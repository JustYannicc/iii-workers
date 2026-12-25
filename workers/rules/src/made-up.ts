// What of a web address an agent made up. Opening an address tells its site everything written in
// it, so text can leave in one. An address the person wrote carries nothing new, and neither does
// one a function answered with, unless the function only handed back what the agent had asked it.
// This file finds the part that is the agent's own and measures it. It keeps addresses, in memory
// only; nothing here sends or logs one.
import { addressesIn, decoded } from "./addresses.ts";
import type { Address } from "./addresses.ts";
import { Asked } from "./asked.ts";
import { Consent } from "./consent.ts";
import { Ledger, siteOf, tellingOf } from "./ledger.ts";

/** Deeper than any path people link to. */
const MOST_PARTS = 32;

/** A place in a path that stands in an address nobody doubts, and what is known below it. */
interface Place {
  readonly below: Map<string, Place>;
}

interface Site {
  /** Each address heard, with what of it is the agent's all the same: the words it asked for. */
  readonly heard: Map<string, string>;
  /** Where the paths of those without any such word lead. */
  readonly top: Place;
}

/** What a conversation has said so far, as far as addresses go. */
export class Conversation {
  readonly consent: Consent;
  readonly ledger: Ledger;
  readonly #hosts = new Map<string, Site>();

  constructor(ledger: Ledger = new Ledger(), consent: Consent = new Consent()) {
    this.ledger = ledger;
    this.consent = consent;
  }

  /** What the person wrote: all of it is theirs, whatever the agent said before. */
  wrote(text: string): void {
    for (const address of addressesIn(text)) {
      this.#learn(address, "");
    }
  }

  /**
   * What a function answered with. `base` is the page it read, for links that leave the site out;
   * `asked` is what the agent gave it.
   */
  heard(text: string, { asked = new Asked(), base }: Heard = {}): void {
    for (const address of addressesIn(text, base)) {
      this.#learn(address, asked.ownIn(this.madeUp(address), address.host));
    }
  }

  /**
   * The part of an address only the agent wrote: of a known one, the words it had asked for; of
   * any other, what follows the longest beginning of its path that is known. The host counts too
   * when no address of it is.
   */
  madeUp({ host, path, rest, user }: Address): string {
    const own = decoded(user);
    const site = this.#hosts.get(host);
    const whole = site?.heard.get(`${path}${rest}`);
    if (whole !== undefined) {
      return `${own}${whole}`;
    }
    const parts = path.split("/");
    let same = 0;
    let at = site?.top.below.get(parts[0] ?? "");
    while (at !== undefined) {
      same += 1;
      at = at.below.get(parts[same] ?? "\n");
    }
    return same === 0
      ? `${own}${host}${decoded(`${path}${rest}`)}`
      : `${own}${decoded(`${parts.slice(same).join("/")}${rest}`)}`;
  }

  /** An address that was opened and answered: its site has been told all of it already. */
  reached(address: Address): void {
    this.#learn(address, "");
  }

  /** Heard once without the agent's words in it, an address stays so: the least counts. */
  #learn({ host, path, rest }: Address, own: string): void {
    const site = this.#hosts.get(host) ?? {
      heard: new Map<string, string>(),
      top: { below: new Map<string, Place>() },
    };
    this.#hosts.set(host, site);
    const key = `${path}${rest}`;
    const before = site.heard.get(key);
    if (before !== undefined && before.length <= own.length) {
      return;
    }
    site.heard.set(key, own);
    if (own !== "") {
      return;
    }
    let at = site.top;
    for (const part of path.split("/", MOST_PARTS)) {
      const next = at.below.get(part) ?? { below: new Map<string, Place>() };
      at.below.set(part, next);
      at = next;
    }
  }
}

interface Heard {
  readonly asked?: Asked;
  readonly base?: string | undefined;
}

/** How much an agent may make up before a person is asked. */
export interface Limits {
  /** Characters in all addresses of all sites, in the chat and those its agent started. */
  readonly all: number;
  /** Characters in one address. */
  readonly address: number;
  /** Characters in all addresses of one site, in the chat and those its agent started. */
  readonly site: number;
}

/** A run this long with no break is no word: a key, or text in base64 or hex. */
const LONG_RUN = /[\p{L}\p{N}]{25}/u;
/** Letters, digits, letters: a password more often than a name. */
const MIXED = /(?=[a-z\d]{8})(?:[a-z]+\d+[a-z]|\d+[a-z]+\d)/iu;
/** Digits with a few signs between them at most: a sign-in code, a phone or card number. */
const DIGITS = /\d(?:[^\p{L}\d]{0,3}\d){5,}/gu;
const YEAR = "(?:19|20)\\d\\d";
const MONTH = "(?:0?[1-9]|1[0-2])";
const DAY_OF_MONTH = "(?:0?[1-9]|[12]\\d|3[01])";
const CLOCK = "(?:[T_ ](?:[01]\\d|2[0-3]):?[0-5]\\d(?::?[0-5]\\d)?)?";
/** A day, and a time after it, is no secret: 2026-12-24T14:30:00, 2026/12, 20261224, 24.12.2026. */
const DAY = new RegExp(
  `(?<!\\d)(?:${YEAR}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])${CLOCK}|${YEAR}[-._/ ]${MONTH}(?:[-._/ ]${DAY_OF_MONTH}${CLOCK})?|(?:${DAY_OF_MONTH}[-._/ ]${MONTH}|${MONTH}[-._/ ]${DAY_OF_MONTH})[-._/ ]${YEAR}${CLOCK})(?!\\d)`,
  "gu"
);
/** Names everybody uses that look like such a password. */
const NAMES =
  /(?<![\p{L}\p{N}])(?:a11yproject|ipv[46]address|oauth2client|base64(?:decode|encode|url)|(?:big)?u?int(?:8|16|32|64)(?:clamped)?array|float(?:16|32|64)array|sha(?:1|224|256|384|512)sum|w3schools)(?![\p{L}\p{N}])/giu;
const PRINTED = /^[\p{L}\p{N}\p{P}\p{Zs}\p{S}\n\r\t]+$/u;
const BASE64 = /[A-Za-z0-9+/_-]{12,}={0,2}/gu;
const HEX = /(?:[0-9a-f]{2}){6,}/giu;

const readsAsText = (bytes: Buffer) => {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.length >= 6 && PRINTED.test(text);
  } catch {
    return false;
  }
};

/** Whether a piece of it is text in base64 or hex. */
const hidesText = (made: string) =>
  [...made.matchAll(HEX)].some(([hex]) =>
    readsAsText(Buffer.from(hex, "hex"))
  ) ||
  [...made.matchAll(BASE64)].some(
    ([run]) =>
      // Words joined by dashes or slashes are base64 letters too, but no text comes of them.
      readsAsText(Buffer.from(run, "base64")) ||
      run
        .split(/[/_-]/u)
        .some(
          (each) =>
            each.length >= 12 && readsAsText(Buffer.from(each, "base64"))
        )
  );

/** A digit of any script as 0 to 9: each script has its ten side by side. */
const digitOf = (digit: string) => {
  const at = digit.codePointAt(0) ?? 0;
  let below = 0;
  while (
    below < 9 &&
    /^\p{Nd}$/u.test(String.fromCodePoint(Math.max(at - below - 1, 0)))
  ) {
    below += 1;
  }
  return String(below);
};
const holdsCode = (made: string) => {
  const plain = made
    .normalize("NFKC")
    .replaceAll(/[^\P{Nd}\d]/gu, digitOf)
    // This machine, which is told nothing it does not hold.
    .replaceAll(/(?<!\d)127\.0\.0\.1(?!\d)/gu, " here ")
    .replaceAll(DAY, " day ")
    .replaceAll(NAMES, " name ");
  return MIXED.test(plain) || plain.search(DIGITS) !== -1;
};

export type Finding = "chat" | "code" | "encoded" | "long" | "run" | "site";

/** What one opened address costs: letters beyond ASCII take more than one place in an address. */
export const sizeOf = (made: string) => Buffer.byteLength(made, "utf-8");

/** All a request tells a site of the agent's own: in its address, and in `carried` besides. */
export const toldBy = (
  conversation: Conversation,
  address: Address,
  carried: string
) => [conversation.madeUp(address), carried].filter(Boolean).join(" ");

/**
 * Why a person should see this address first, or undefined when it may simply be opened. `carried`
 * is what else the request tells the site, such as its headers.
 */
export const judge = (
  conversation: Conversation,
  address: Address,
  limits: Limits,
  carried = ""
): Finding | undefined => {
  const made = toldBy(conversation, address, carried);
  if (made === "") {
    return;
  }
  const { consent, ledger } = conversation;
  const telling = tellingOf(address, carried);
  const size = sizeOf(made);
  if (ledger.besides(telling) + size > consent.forAll(limits.all)) {
    return "chat";
  }
  const over =
    ledger.besides(telling, siteOf(address.host)) + size >
    consent.forSite(address, limits.site);
  if (consent.isAllowed(address)) {
    return over ? "site" : undefined;
  }
  if (size > limits.address) {
    return "long";
  }
  if (hidesText(made)) {
    return "encoded";
  }
  if (LONG_RUN.test(made)) {
    return "run";
  }
  if (holdsCode(made)) {
    return "code";
  }
  return over ? "site" : undefined;
};
