// The calls behind the sign-in panel, without React: each action dispatches flow events and calls
// the gateway. A newer start or a close makes the answers of an older one moot, and a sign-in the
// proxy opened for an abandoned flow is cancelled there, even when its start answers late.
import { errorMessage } from "@iii-dev/console-ui/format";

import { addressProblem, pendingState } from "./sign-in-flow.ts";
import type { SignInEvent, SignInFlow } from "./sign-in-flow.ts";
import type { SignInProgress, SignInProvider, SignInStarted } from "./types.ts";

export interface SignInCalls {
  readonly signInStart: (provider: SignInProvider) => Promise<SignInStarted>;
  readonly signInFinish: (
    provider: SignInProvider,
    state: string,
    redirectUrl: string
  ) => Promise<SignInProgress>;
  readonly signInStatus: (state: string) => Promise<SignInProgress>;
  readonly signInCancel: (
    state: string
  ) => Promise<{ readonly cancelled: boolean }>;
}

export interface SignInDriver {
  /** Each resolves once its call has answered; none rejects. */
  readonly start: (provider: SignInProvider) => Promise<void>;
  readonly finish: () => Promise<void>;
  readonly check: () => Promise<void>;
  /** Closes the panel and cancels a sign-in the proxy still holds. */
  readonly cancel: () => Promise<void>;
  /** The page is going away: drop the flow's answers and cancel what the proxy holds. */
  readonly abandon: () => Promise<void>;
}

export const signInDriver = ({
  calls,
  dispatch,
  read,
  onSignedIn,
}: {
  calls: () => SignInCalls;
  dispatch: (event: SignInEvent) => void;
  read: () => SignInFlow;
  onSignedIn: () => void;
}): SignInDriver => {
  let generation = 0;

  const cancelQuietly = async (state: string) => {
    try {
      await calls().signInCancel(state);
    } catch {
      // The proxy forgets an unfinished sign-in by itself; nothing to tell the person.
    }
  };

  /** Ends the current flow at once: its answers are dropped. The sign-in it left open, if any. */
  const drop = () => {
    generation += 1;
    return pendingState(read());
  };

  const cancelPending = async (pending: string | null) => {
    if (pending !== null) {
      await cancelQuietly(pending);
    }
  };

  const abandon = async () => {
    await cancelPending(drop());
  };

  /** One call's answer as an event, unless a newer flow began meanwhile. */
  const settle = async <T>(
    work: Promise<T>,
    toEvent: (value: T) => SignInEvent
  ) => {
    const mine = generation;
    let event: SignInEvent;
    try {
      event = toEvent(await work);
    } catch (error) {
      event = { message: errorMessage(error), type: "call-failed" };
    }
    if (mine !== generation) {
      return null;
    }
    dispatch(event);
    return event;
  };

  const progress = async (work: Promise<SignInProgress>) => {
    const event = await settle(work, (value) => ({
      progress: value,
      type: "progress",
    }));
    if (event?.type === "progress" && event.progress.status === "ok") {
      onSignedIn();
    }
  };

  const start = async (provider: SignInProvider) => {
    const cancelling = cancelPending(drop());
    const mine = generation;
    dispatch({ provider, type: "start" });
    try {
      const started = await calls().signInStart(provider);
      if (mine === generation) {
        dispatch({ started, type: "started" });
      } else {
        await cancelQuietly(started.state);
      }
    } catch (error) {
      if (mine === generation) {
        dispatch({ message: errorMessage(error), type: "call-failed" });
      }
    }
    await cancelling;
  };

  const finish = async () => {
    const now = read();
    if (now.phase !== "open" || now.busy) {
      return;
    }
    const problem = addressProblem(now.address);
    if (problem !== null) {
      dispatch({ message: problem, type: "call-failed" });
      return;
    }
    dispatch({ type: "finish" });
    await progress(
      calls().signInFinish(now.provider, now.state, now.address.trim())
    );
  };

  /** While the address is still to be pasted: has the proxy finished on its own? */
  const poll = async (state: string) => {
    const mine = generation;
    dispatch({ type: "poll" });
    let answer: SignInProgress | null = null;
    try {
      answer = await calls().signInStatus(state);
    } catch {
      // A failed read says nothing about the sign-in; the next one may.
    }
    if (mine !== generation) {
      return;
    }
    dispatch({ progress: answer, type: "polled" });
    if (answer?.status === "ok") {
      onSignedIn();
    }
  };

  const check = async () => {
    const now = read();
    if (now.phase === "open" && !now.busy && !now.polling) {
      await poll(now.state);
      return;
    }
    if (now.phase !== "waiting" || now.busy) {
      return;
    }
    dispatch({ type: "check" });
    await progress(calls().signInStatus(now.state));
  };

  const cancel = async () => {
    const pending = drop();
    dispatch({ type: "close" });
    await cancelPending(pending);
  };

  return { abandon, cancel, check, finish, start };
};
