// The sign-in flow as plain state. A redirect flow: start, paste the address the browser landed
// on, finish, then wait for the proxy to say ok or error. A device flow: start, enter the code at
// the vendor's page, and wait. The panel renders it; sign-in-driver.ts makes the calls.
import type { SignInProgress, SignInProvider, SignInStarted } from "./types.ts";

export type SignInFlow =
  | { readonly phase: "idle" }
  | { readonly phase: "starting"; readonly provider: SignInProvider }
  | {
      readonly phase: "open";
      readonly provider: SignInProvider;
      readonly state: string;
      readonly url: string;
      readonly address: string;
      readonly busy: boolean;
      readonly error: string | null;
      /**
       * Status reads while the address is still to be pasted: when the browser and the proxy share
       * a machine, the proxy takes the vendor's callback itself and finishes on its own.
       */
      readonly checks: number;
      readonly polling: boolean;
    }
  | {
      readonly phase: "waiting";
      readonly provider: SignInProvider;
      readonly state: string;
      readonly url: string;
      /** A device flow: the person enters this code at `url` (null when the proxy sent none). */
      readonly device: { readonly userCode: string | null } | null;
      /** Status reads so far, the ones the page makes on its own included. */
      readonly checks: number;
      readonly busy: boolean;
      readonly error: string | null;
    }
  | { readonly phase: "done"; readonly provider: SignInProvider }
  | {
      readonly phase: "failed";
      readonly provider: SignInProvider;
      readonly message: string;
    };

export type SignInEvent =
  | { readonly type: "start"; readonly provider: SignInProvider }
  | { readonly type: "started"; readonly started: SignInStarted }
  | { readonly type: "address"; readonly value: string }
  | { readonly type: "finish" }
  | { readonly type: "check" }
  | { readonly type: "poll" }
  /** A status read made while open; null when the read itself failed, which changes nothing. */
  | { readonly type: "polled"; readonly progress: SignInProgress | null }
  | { readonly type: "progress"; readonly progress: SignInProgress }
  | { readonly type: "call-failed"; readonly message: string }
  | { readonly type: "close" };

export const idle: SignInFlow = { phase: "idle" };

const progressed = (
  flow: Extract<SignInFlow, { phase: "open" | "waiting" }>,
  progress: SignInProgress
): SignInFlow => {
  if (progress.status === "ok") {
    return { phase: "done", provider: flow.provider };
  }
  if (progress.status === "error") {
    return {
      message: progress.error ?? "The proxy could not finish the sign-in.",
      phase: "failed",
      provider: flow.provider,
    };
  }
  return {
    busy: false,
    checks: flow.phase === "waiting" ? flow.checks + 1 : 0,
    device: flow.phase === "waiting" ? flow.device : null,
    error: null,
    phase: "waiting",
    provider: flow.provider,
    state: flow.state,
    url: flow.url,
  };
};

/** A status read while open: done or failed ends it; anything else keeps waiting for the paste. */
const polled = (
  flow: Extract<SignInFlow, { phase: "open" }>,
  progress: SignInProgress | null
): SignInFlow => {
  if (progress?.status === "ok") {
    return { phase: "done", provider: flow.provider };
  }
  if (progress?.status === "error" && !flow.busy) {
    return progressed(flow, progress);
  }
  return { ...flow, checks: flow.checks + 1, polling: false };
};

/** A started sign-in: a device flow waits on its own, a redirect flow asks for the address. */
const opened = (provider: SignInProvider, started: SignInStarted): SignInFlow =>
  started.flow === "device"
    ? {
        busy: false,
        checks: 0,
        device: { userCode: started.userCode ?? null },
        error: null,
        phase: "waiting",
        provider,
        state: started.state,
        url: started.url,
      }
    : {
        address: "",
        busy: false,
        checks: 0,
        error: null,
        phase: "open",
        polling: false,
        provider,
        state: started.state,
        url: started.url,
      };

type AnswerEvent = Extract<
  SignInEvent,
  { type: "polled" | "progress" | "call-failed" }
>;

const isAnswer = (event: SignInEvent): event is AnswerEvent =>
  event.type === "polled" ||
  event.type === "progress" ||
  event.type === "call-failed";

/** What a call's answer does to the flow. */
const answered = (flow: SignInFlow, event: AnswerEvent): SignInFlow => {
  if (event.type === "polled") {
    return flow.phase === "open" ? polled(flow, event.progress) : flow;
  }
  if (flow.phase !== "open" && flow.phase !== "waiting") {
    return event.type === "call-failed" && flow.phase === "starting"
      ? { message: event.message, phase: "failed", provider: flow.provider }
      : flow;
  }
  return event.type === "progress"
    ? progressed(flow, event.progress)
    : { ...flow, busy: false, error: event.message };
};

export const signInStep = (
  flow: SignInFlow,
  event: SignInEvent
): SignInFlow => {
  if (isAnswer(event)) {
    return answered(flow, event);
  }
  switch (event.type) {
    case "start": {
      return { phase: "starting", provider: event.provider };
    }
    case "close": {
      return idle;
    }
    case "started": {
      return flow.phase === "starting"
        ? opened(flow.provider, event.started)
        : flow;
    }
    case "address": {
      return flow.phase === "open"
        ? { ...flow, address: event.value, error: null }
        : flow;
    }
    case "finish": {
      return flow.phase === "open"
        ? { ...flow, busy: true, error: null }
        : flow;
    }
    case "check": {
      return flow.phase === "waiting"
        ? { ...flow, busy: true, error: null }
        : flow;
    }
    case "poll": {
      return flow.phase === "open" && !flow.busy
        ? { ...flow, polling: true }
        : flow;
    }
    default: {
      return event satisfies never;
    }
  }
};

/** How often, and how many times, the page asks on its own while the proxy says "wait". */
export const AUTO_CHECK_MS = 3000;
// 100 reads every 3 s: five minutes, long enough to type a device code at the vendor's page.
export const AUTO_CHECKS = 100;

/** When to ask again by itself, or null: only while waiting, idle, and not too often. */
export const nextCheckIn = (flow: SignInFlow): number | null => {
  if (flow.phase === "open") {
    return !flow.busy && !flow.polling && flow.checks < AUTO_CHECKS
      ? AUTO_CHECK_MS
      : null;
  }
  return flow.phase === "waiting" &&
    !flow.busy &&
    flow.error === null &&
    flow.checks < AUTO_CHECKS
    ? AUTO_CHECK_MS
    : null;
};

/** The flow holds a sign-in the proxy started and has not finished: closing it should cancel. */
export const pendingState = (flow: SignInFlow): string | null =>
  flow.phase === "open" || flow.phase === "waiting" ? flow.state : null;

/** What is wrong with a pasted address before it is sent, or null when it looks right. */
export const addressProblem = (value: string): string | null => {
  const text = value.trim();
  if (text === "") {
    return "Paste the address first.";
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "That isn't a web address. Copy the whole address from the browser's address bar.";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "That isn't a web address. Copy the whole address from the browser's address bar.";
  }
  return url.searchParams.has("code") || url.searchParams.has("error")
    ? null
    : "That address has no sign-in code in it. Copy the address of the page you landed on after signing in.";
};

export interface Announcement {
  readonly text: string;
  readonly urgency: "polite" | "assertive";
}

/** What a screen reader hears when the flow moves to this state; null for nothing new. */
export const signInAnnouncement = (
  flow: SignInFlow,
  name: (provider: SignInProvider) => string
): Announcement | null => {
  switch (flow.phase) {
    case "idle": {
      return null;
    }
    case "starting": {
      return {
        text: `Starting the sign-in to ${name(flow.provider)}.`,
        urgency: "polite",
      };
    }
    case "open": {
      return flow.error === null
        ? {
            text: "Sign-in page ready. Open it, sign in, then paste the address you land on, on localhost or 127.0.0.1.",
            urgency: "polite",
          }
        : { text: flow.error, urgency: "assertive" };
    }
    case "waiting": {
      if (flow.error !== null) {
        return { text: flow.error, urgency: "assertive" };
      }
      if (flow.checks > 0) {
        return null;
      }
      return flow.device?.userCode === undefined ||
        flow.device.userCode === null
        ? {
            text: "Waiting for the proxy to finish the sign-in.",
            urgency: "polite",
          }
        : {
            text: `Open the sign-in page and enter the code ${flow.device.userCode.split("").join(" ")}.`,
            urgency: "polite",
          };
    }
    case "done": {
      return {
        text: `Signed in to ${name(flow.provider)}.`,
        urgency: "polite",
      };
    }
    case "failed": {
      return { text: flow.message, urgency: "assertive" };
    }
    default: {
      return flow satisfies never;
    }
  }
};
