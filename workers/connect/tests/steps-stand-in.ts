// A worker that signs its accounts in itself, step by step, as connect/worker-steps describes:
// a QR code first, a code typed on the phone instead when asked, a password asked once the code is
// confirmed, or a tab of iii's browser. It knows nothing of connect beyond that contract, and it
// keeps its sign-ins in memory, so a test can restart it (`restart`), take it away (`down`) and
// read what connect asked of it. Served on connect's own stand-in engine beside the engine's lists
// that say it runs.
import { Deferred, Effect } from "effect";
import type { Layer } from "effect";
import { implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { browserSessions, functionsList, workersList } from "../src/callees.ts";
import {
  fromConnect,
  StepUnavailable,
  workerSteps,
} from "../src/worker-steps.ts";

export const WORKER = "chat-bridge";
export const SERVICE = "chat-bridge-chat";
export const NAME = "Chat";
/** What the stand-in's QR code holds, and the code it shows: values no record may ever hold. */
export const QR = "QR-PLANTED-5e2f9a1c7d40b";
export const CODE = "PAIR-7Q3X-PL4N";
/** A password a person types into an asked field: it too may reach no record. */
export const PASSWORD = "pw-planted-91b0c3";
/** Words of the stand-in's own failures, which connect must never repeat. */
export const OWN_WORDS = "bridge-words-planted-2d8e";
export const IDENTITY = { id: "chat:+41790000001", name: "+41 79 000 00 01" };

const { available, bring, cancel, check, confirm, dropBrought, forget, step } =
  workerSteps(WORKER);

type Mode = "qr" | "browser";

interface SignIn {
  readonly account: string;
  readonly service: string;
  stage: "qr" | "phone" | "code" | "password" | "browser";
}

export interface StandIn {
  /** What the first step shows. */
  mode: Mode;
  /** What its QR code holds. */
  qr: string;
  /** A sign-in id the next steps of a sign-in in progress answer under instead of their own. */
  answerAs: string | undefined;
  /** Whether its QR code offers a code instead. */
  offersInstead: boolean;
  /** The person scanned the code, or confirmed it on their phone, or signed in in the tab. */
  confirmed: boolean;
  /** The worker answers every call as unavailable while this is set. */
  down: boolean;
  /** The worker answers only its sign-outs (`forget`) as unavailable while this is set. */
  forgetDown: boolean;
  /**
   * The workers the engine lists the step functions as served by: the stand-in itself unless set,
   * so a test can have them listed as another worker's, or twice.
   */
  listedBy: readonly string[] | undefined;
  /** Whether the engine lists the stand-in as connected now, unless set; else it follows running. */
  connected: boolean | undefined;
  /** Whether the engine lists it as running and serving its steps. */
  running: boolean;
  /** The engine cannot list functions while this is set. */
  listsDown: boolean;
  /** A new sign-in's first step waits for this before it answers, when set. */
  firstStepWaits: Deferred.Deferred<boolean> | undefined;
  /** A step that only asks what is shown now waits for this before it answers, when set. */
  pollWaits: Deferred.Deferred<boolean> | undefined;
  /** Tabs iii's browser has open. */
  readonly tabs: Set<string>;
  /** A refusal the next step answers with, in the worker's words. */
  refuseWith: string | undefined;
  /**
   * What it says when asked whether a sign-in can start: nothing (it serves no answer, as a worker
   * from before the question), yes, or no with its words.
   */
  availability: "unserved" | "yes" | { readonly why: string };
  /** What the worker says a removal does beyond the machine, when it says so. */
  removing?: string;
  /** What the worker says the person should know of the row now, when it says so. */
  note?: string;
  /** The hosts whose cookies it takes, when it takes the sign-in of the person's own browser. */
  brings?: readonly string[];
  /** The cookies it was brought, each time. */
  readonly brought: (readonly {
    readonly name: string;
    readonly value: string;
  }[])[];
  /** The marks of those it was told to forget unused. */
  readonly dropped: string[];
  /** The accounts it signed in with them that wait for the person's answer, by account. */
  readonly unconfirmed: Map<
    string,
    { readonly name: string; readonly sign_in: string }
  >;
  /** Every answer it was given to whose account one is. */
  readonly answers: string[];
  /** Who a finished sign-in is. */
  identity: { readonly id: string; readonly name: string };
  /** The words the worker labels its phone field and its other way with. */
  words: { phone: string; instead: string };
  readonly signIns: Map<string, SignIn>;
  readonly asked: { readonly input?: Readonly<Record<string, string>> }[];
  readonly cancelled: string[];
  readonly forgotten: string[];
  /** Every sign-out asked of it, answered or not. */
  readonly forgetsAsked: string[];
  /** Holds a check's answer: `decided` once the worker has it, sent when the test completes `go`. */
  checkHeld:
    | {
        readonly decided: Deferred.Deferred<boolean>;
        readonly go: Deferred.Deferred<boolean>;
      }
    | undefined;
  /** Every account it was asked to check. */
  readonly checks: string[];
  /** The accounts the network has signed out, which a check says no longer work. */
  readonly loggedOut: Set<string>;
  /** The worker restarts: it forgets every sign-in in progress. */
  readonly restart: () => void;
}

export const standIn = (mode: Mode = "qr"): StandIn => {
  const signIns = new Map<string, SignIn>();
  return {
    answers: [],
    asked: [],
    brought: [],
    dropped: [],
    unconfirmed: new Map(),
    availability: "unserved",
    cancelled: [],
    confirmed: false,
    connected: undefined,
    down: false,
    forgetDown: false,
    forgetsAsked: [],
    checkHeld: undefined,
    checks: [],
    loggedOut: new Set(),
    forgotten: [],
    listedBy: undefined,
    answerAs: undefined,
    mode,
    offersInstead: true,
    qr: QR,
    refuseWith: undefined,
    identity: IDENTITY,
    words: { instead: "Use a code instead", phone: "Phone number" },
    restart: () => {
      signIns.clear();
    },
    running: true,
    listsDown: false,
    firstStepWaits: undefined,
    pollWaits: undefined,
    signIns,
    tabs: new Set(),
  };
};

const SOON = () => new Date(Date.now() + 60_000).toISOString();

let made = 0;
const nextId = () => {
  made += 1;
  return `si-${made}`;
};

const asked = (id: string, kind: "phone" | "password", label: string) => ({
  ask: [{ kind, label, name: kind }],
  sign_in_id: id,
});

/** What a sign-in at its stage shows: once confirmed, a QR code or a tab is done, a code asks on. */
const shown = (world: StandIn, id: string, sign: SignIn) => {
  if (world.confirmed && (sign.stage === "qr" || sign.stage === "browser")) {
    world.signIns.delete(id);
    return { done: world.identity };
  }
  if (world.confirmed && sign.stage === "code") {
    sign.stage = "password";
  }
  if (sign.stage === "browser") {
    return { browser: { tab: "tab-sign-in" }, sign_in_id: id };
  }
  if (sign.stage === "phone") {
    return asked(id, "phone", world.words.phone);
  }
  if (sign.stage === "password") {
    return asked(id, "password", "Two-step password");
  }
  if (sign.stage === "code") {
    return {
      code: CODE,
      expires_at: SOON(),
      link: "https://chat.example.com/link",
      show: "code" as const,
      sign_in_id: id,
    };
  }
  const qr = {
    data: world.qr,
    expires_at: SOON(),
    show: "qr" as const,
    sign_in_id: id,
  };
  return world.offersInstead
    ? {
        ...qr,
        instead: { input: { use: "code" }, label: world.words.instead },
      }
    : qr;
};

const unavailable = () =>
  Effect.fail(new StepUnavailable({ reason: `${OWN_WORDS} at ${QR}` }));

/** The next step of a sign-in in progress, from the answers to the last one. */
const goOn = (
  world: StandIn,
  input: {
    readonly account: string;
    readonly service: string;
    readonly sign_in_id: string;
    readonly input?: Readonly<Record<string, string>>;
  }
) => {
  const sign = world.signIns.get(input.sign_in_id);
  if (sign?.account !== input.account || sign.service !== input.service) {
    return { refused: { why: "This sign-in ended; start again." } };
  }
  const given = input.input ?? {};
  if (given.use === "code") {
    sign.stage = "phone";
  } else if (sign.stage === "phone" && given.phone !== undefined) {
    sign.stage = "code";
  } else if (sign.stage === "password" && given.password !== undefined) {
    world.signIns.delete(input.sign_in_id);
    return { done: world.identity };
  }
  const answer = shown(world, input.sign_in_id, sign);
  return world.answerAs !== undefined && "sign_in_id" in answer
    ? { ...answer, sign_in_id: world.answerAs }
    : answer;
};

/** The stand-in's steps, and the engine's lists that say whether it runs. */
export const standInLayer = (
  world: StandIn
): Layer.Layer<never, never, IIIWorker> =>
  serve(
    implement(step, (input) =>
      Effect.gen(function* stepping() {
        yield* fromConnect;
        world.asked.push(
          input.input === undefined ? {} : { input: input.input }
        );
        if (
          world.pollWaits !== undefined &&
          input.sign_in_id !== undefined &&
          input.input === undefined
        ) {
          yield* Deferred.await(world.pollWaits);
        }
        if (world.down) {
          return yield* unavailable();
        }
        if (world.refuseWith !== undefined) {
          return { refused: { why: world.refuseWith } };
        }
        if (input.sign_in_id === undefined && world.brought.length > 0) {
          world.unconfirmed.set(input.account, {
            name: world.identity.name,
            sign_in: `brought-${world.brought.length}`,
          });
          return { whose: { name: world.identity.name } };
        }
        if (input.sign_in_id === undefined) {
          if (world.firstStepWaits !== undefined) {
            yield* Deferred.await(world.firstStepWaits);
          }
          const id = nextId();
          const sign: SignIn = {
            account: input.account,
            service: input.service,
            stage: world.mode === "browser" ? "browser" : "qr",
          };
          if (sign.stage === "browser") {
            world.tabs.add("tab-sign-in");
          }
          world.signIns.set(id, sign);
          return shown(world, id, sign);
        }
        return goOn(world, { ...input, sign_in_id: input.sign_in_id });
      })
    ),
    implement(bring, ({ secret_cookies: cookies }) =>
      Effect.gen(function* bringing() {
        yield* fromConnect;
        if (world.down) {
          return yield* unavailable();
        }
        if (cookies.length === 0) {
          return { refused: { why: "That sign-in arrived incomplete." } };
        }
        world.brought.push(cookies);
        return {
          brought: true as const,
          mark: `mark-${world.brought.length}`,
        };
      })
    ),
    implement(dropBrought, ({ mark }) =>
      Effect.gen(function* dropping() {
        yield* fromConnect;
        if (world.down) {
          return yield* unavailable();
        }
        world.dropped.push(mark);
        return { dropped: true };
      })
    ),
    implement(confirm, ({ account, sign_in: signIn, yes }) =>
      Effect.gen(function* confirming() {
        yield* fromConnect;
        if (world.down) {
          return yield* unavailable();
        }
        world.answers.push(`${account}: ${yes ? "yes" : "no"}`);
        if (world.unconfirmed.get(account)?.sign_in !== signIn) {
          return { over: true as const };
        }
        return world.unconfirmed.delete(account) && yes
          ? { done: world.identity }
          : { over: true as const };
      })
    ),
    implement(cancel, (input) =>
      Effect.gen(function* cancelling() {
        yield* fromConnect;
        if (world.down) {
          return yield* unavailable();
        }
        world.cancelled.push(input.sign_in_id);
        return { cancelled: world.signIns.delete(input.sign_in_id) };
      })
    ),
    implement(forget, (input) =>
      Effect.gen(function* forgetting() {
        yield* fromConnect;
        world.forgetsAsked.push(`${input.service}/${input.account}`);
        if (world.down || world.forgetDown) {
          return yield* unavailable();
        }
        world.forgotten.push(`${input.service}/${input.account}`);
        return { forgotten: true };
      })
    ),
    implement(check, (input) =>
      Effect.gen(function* checkingOne() {
        yield* fromConnect;
        if (world.down) {
          return yield* unavailable();
        }
        world.checks.push(input.account);
        const works = !world.loggedOut.has(input.account);
        if (world.checkHeld !== undefined) {
          yield* Deferred.succeed(world.checkHeld.decided, works);
          yield* Deferred.await(world.checkHeld.go);
        }
        return { works };
      })
    ),
    implement(available, (input) =>
      Effect.gen(function* answering() {
        yield* fromConnect;
        if (world.availability === "unserved") {
          // As a worker that serves no answer: the call fails, as one to an unknown function does.
          return yield* Effect.die(new Error(`no function ${input.service}`));
        }
        const waits = [...world.unconfirmed].map(([account, waiting]) => ({
          account,
          ...waiting,
        }));
        const beside = {
          ...(world.brings === undefined
            ? undefined
            : { brings: world.brings }),
          ...(waits.length === 0 ? undefined : { unconfirmed: waits }),
          ...(world.note === undefined ? undefined : { note: world.note }),
          ...(world.removing === undefined
            ? undefined
            : { removing: world.removing }),
        };
        return world.availability === "yes"
          ? { available: true as const, ...beside }
          : {
              available: false as const,
              ...beside,
              why: world.availability.why,
            };
      })
    ),
    implement(functionsList, () =>
      world.listsDown
        ? Effect.die(new Error("the engine did not answer"))
        : Effect.sync(() => ({
            functions: world.running
              ? [step, cancel, forget].flatMap(({ id }) =>
                  (world.listedBy ?? [WORKER]).map((name) => ({
                    function_id: id,
                    worker_name: name,
                  }))
                )
              : [],
          }))
    ),
    implement(workersList, () =>
      Effect.sync(() => ({
        workers:
          (world.connected ?? world.running)
            ? [{ name: WORKER, status: "connected" }]
            : [],
      }))
    ),
    implement(browserSessions, () =>
      Effect.sync(() => ({
        sessions: [...world.tabs].map((tab) => ({ session_id: tab })),
      }))
    )
  );
