// What one of the bridge's login steps is as connect draws it: a QR code or a code to type, with
// when it stops working; up to four fields to ask; or the end of the sign-in, in plain words, for
// a step connect cannot draw (a webview, an emoji to compare, a browser's cookies for a network
// that does not sign in in iii's browser) or a field the network's module refuses. A network that
// does sign in there hands its cookies step over in sign-in-browser.ts. Pure: the sign-in remembers what is shown and asked, and sign-in.ts
// talks to the bridge.
import type { StepAnswer, StepUnavailable } from "connect/worker-steps";
import type { Deferred, Fiber, Option } from "effect";
import type { BackendUnavailable, Refused } from "messages/backend";

import type { Step } from "./bridges.ts";
import type { Bridge } from "./environment.ts";
import type { AskKind, Network } from "./networks/network.ts";
import type { KeptLogin } from "./sign-in-state.ts";
import { ENDS } from "./sign-in-words.ts";

export type Answer = typeof StepAnswer.Type;
export type Failed =
  | BackendUnavailable
  | (Refused & { readonly errcode?: string | undefined });

/** The most a refusal says, as connect takes it. */
export const MOST_WHY = 300;
/** The most a label says, as connect takes it. */
const MOST_LABEL = 200;
/** The most fields connect asks at once. */
const MOST_ASKED = 4;

/** A sign-in in progress, as this worker keeps it while the worker runs. */
export interface SignIn {
  readonly account: string;
  /** connect's row: the service of the network it signs in. */
  readonly service: string;
  readonly startedAt: number;
  /** The name's record as the sign-in started: done may replace exactly that. */
  readonly atStart: Option.Option<KeptLogin>;
  /** The ids of the logins the bridge finished for this sign-in, held in memory until it settles. */
  readonly made: Set<string>;
  bridge: Bridge | undefined;
  step: Step | undefined;
  /** For each field asked now, by connect's name: the bridge's field id, and its choices if any. */
  fields: Map<
    string,
    { readonly id: string; readonly choices?: readonly string[] }
  >;
  shown: Answer | undefined;
  codes: number;
  /** Whether the network signs in with a code typed on the phone too, offered beside a QR code. */
  offersCode?: boolean;
  waiting: Fiber.Fiber<Step, Failed> | undefined;
  /** The answer to the fields the person sent, while it is on its way: whoever sends again shares it. */
  answering?: Deferred.Deferred<Answer, StepUnavailable>;
  /** While it is let go of: done with what came of that, for whoever lets go of it again. */
  lettingGo?: Deferred.Deferred<undefined, StepUnavailable>;
  /** While it is let go of: asks it to wait no longer than a moment for what is on its way. */
  hurry?: Deferred.Deferred<undefined>;
  /** Done once the flow that abandons or finishes it has settled. */
  settled?: Deferred.Deferred<undefined>;
  /** The sign-in from the person's own browser this one used, by its mark, deleted once done. */
  own?: { readonly mark: string | undefined };
  /** The browser sign-in web-sessions holds for the bridge's cookies step, by its id, while it waits. */
  handOver?: { readonly id: string; readonly signIn: string } | undefined;
  /** The hand-overs whose tab had the network's session, each noted as left (sign-in-left.ts). */
  reached?: readonly string[];
  /** The last of them: the login the sign-in finishes as goes on with its session. */
  lastTab?: string;
}

/** What a step comes to: something connect draws, or the end of the sign-in, and why. */
export type Shown = { readonly answer: Answer } | { readonly end: string };

export const refused = (why: string): Answer => ({
  refused: { why: why.slice(0, MOST_WHY) },
});

/** A bridge's field name as connect takes it: lowercase letters, digits and dashes. */
const slugOf = (id: string) =>
  id
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+/u, "")
    .slice(0, 32) || "answer";

/**
 * How connect asks for a bridgev2 field, by its type: a password, and a token (a credential too,
 * such as a Discord token), never shown again; a phone number and a code with their own keyboards;
 * anything else, a choice included, as text. A network's module may say otherwise for a field.
 */
const KINDS = new Map<string, AskKind>([
  ["2fa_code", "code"],
  ["password", "password"],
  ["phone_number", "phone"],
  ["token", "password"],
]);

/** The way to a code typed on the phone, offered beside a QR code: the next step takes `use: code`. */
const CODE_INSTEAD = {
  input: { use: "code" },
  label: "Use a code instead",
} as const;

const expiry = (seconds: number) =>
  new Date(Date.now() + seconds * 1000).toISOString();

const display = (
  id: string,
  sign: SignIn,
  next: Step,
  network: Network
): Shown => {
  const data = next.display_and_wait?.data ?? "";
  const kind = next.display_and_wait?.type;
  // The QR code goes as the bridge gave it, with the code flow offered beside it where the network
  // has one: connect checks it against what its page draws, and takes `instead` for one too long,
  // or refuses it in its own words.
  if (kind === "qr" && data !== "") {
    sign.codes += 1;
    const lasts = sign.codes === 1 ? network.lasts.first : network.lasts.next;
    const qr: Extract<Answer, { show: "qr" }> = {
      data,
      expires_at: expiry(lasts),
      show: "qr",
      sign_in_id: id,
    };
    sign.shown =
      sign.offersCode === true ? { ...qr, instead: CODE_INSTEAD } : qr;
    return { answer: sign.shown };
  }
  if (kind === "code" && data !== "" && network.lasts.code !== undefined) {
    sign.shown = {
      code: data,
      expires_at: expiry(network.lasts.code),
      show: "code",
      sign_in_id: id,
    };
    return { answer: sign.shown };
  }
  return {
    end: ENDS.confirmUnseen(network.label),
  };
};

/**
 * Fields to ask. A choice (bridgev2's `select`) is asked as text, its choices named in the label,
 * since connect's asked fields have no kind for a choice; an answer that is none of them is asked
 * again.
 */
const input = (
  id: string,
  sign: SignIn,
  next: Step,
  network: Network
): Shown => {
  const fields = next.user_input?.fields ?? [];
  if (fields.length === 0 || fields.length > MOST_ASKED) {
    return {
      end: ENDS.asksTooMuch(network.label),
    };
  }
  for (const field of fields) {
    const why = network.refuseField(field);
    if (why !== undefined) {
      return { end: why };
    }
  }
  const ask = fields.map((field) => {
    const name = slugOf(field.id);
    const own = network.fields[field.id];
    const label =
      own?.retryLabel?.(next.instructions ?? "") ??
      own?.label ??
      field.name ??
      field.id;
    const choices = field.type === "select" ? field.options : undefined;
    sign.fields.set(
      name,
      choices === undefined ? { id: field.id } : { choices, id: field.id }
    );
    return {
      kind:
        choices === undefined
          ? (own?.kind ?? KINDS.get(field.type) ?? "text")
          : "text",
      label: (choices === undefined
        ? label
        : `${label}: one of ${choices.join(", ")}`
      ).slice(0, MOST_LABEL),
      name,
    };
  });
  sign.shown = { ask, sign_in_id: id };
  return { answer: sign.shown };
};

/** The bridge's step as connect draws it, or the end of the sign-in; the sign-in remembers it. */
export const shownFor = (
  id: string,
  sign: SignIn,
  next: Step,
  network: Network
): Shown => {
  // Hold only the prompt we drew, never the instructions sent with it.
  const { instructions: _instructions, ...step } = next;
  sign.step = step;
  sign.fields = new Map();
  if (next.type === "display_and_wait") {
    return display(id, sign, next, network);
  }
  if (next.type === "user_input") {
    return input(id, sign, next, network);
  }
  return {
    end: ENDS.browserNotCarried(network.label),
  };
};

/** The answers to the fields asked now, by the bridge's ids; none while one is missing or no choice. */
export const answersFor = (
  sign: SignIn,
  given: Readonly<Record<string, string>>
): Readonly<Record<string, string>> | undefined => {
  const answers: Record<string, string> = {};
  for (const [name, field] of sign.fields) {
    const value = given[name];
    if (
      value === undefined ||
      value === "" ||
      (field.choices !== undefined && !field.choices.includes(value))
    ) {
      return;
    }
    answers[field.id] = value;
  }
  return answers;
};
