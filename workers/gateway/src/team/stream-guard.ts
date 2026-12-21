import { verifierUnavailable } from "./verification.ts";

// A stale writer cannot validate a key. A replacement key would not help.
export class StaleOwnerError extends Error {
  override readonly name = "StaleOwnerError";
}

export interface StreamAuthority {
  readonly recheck: (signal: AbortSignal) => Promise<void>;
  readonly fresh?: () => boolean;
  readonly waitForNextConfirmation?:
    | ((signal: AbortSignal) => Promise<boolean>)
    | undefined;
  readonly waitForConfirmation?:
    | ((signal: AbortSignal) => Promise<boolean>)
    | undefined;
}

export const confirmFresh = async (
  auth: Pick<StreamAuthority, "fresh" | "waitForConfirmation">,
  signal: AbortSignal
) => {
  signal.throwIfAborted();
  if (
    auth.waitForConfirmation &&
    auth.fresh?.() === false &&
    !(await auth.waitForConfirmation(signal))
  ) {
    throw new StaleOwnerError();
  }
  signal.throwIfAborted();
  if (auth.fresh?.() === false) {
    throw new StaleOwnerError();
  }
};

// A periodic identity check may become due during a pause. Wait for the
// writer before starting its five-second timer. Park output behind the same
// check, so a revoked key never receives the backlog after recovery.
export const monitor = (auth: StreamAuthority, stop: AbortController) => {
  const { signal } = stop;
  let pending: Promise<void> | undefined;
  const check = async (periodic: boolean): Promise<void> => {
    await confirmFresh(auth, signal);
    if (!periodic) {
      await auth.recheck(signal);
      return;
    }
    const verify = async () => {
      await auth.recheck(AbortSignal.any([signal, AbortSignal.timeout(5000)]));
    };
    try {
      await verify();
    } catch (error) {
      if (
        !verifierUnavailable(error) ||
        !auth.waitForNextConfirmation ||
        signal.aborted
      ) {
        throw error;
      }
      // Only this read can be retried, and only once. Output stays behind
      // the pending check through renewal and the final verifier answer.
      if (!(await auth.waitForNextConfirmation(signal))) {
        throw new StaleOwnerError();
      }
      signal.throwIfAborted();
      if (auth.fresh?.() === false) {
        throw new StaleOwnerError();
      }
      await verify();
    }
  };
  const interval = setInterval(() => {
    if (pending) {
      return;
    }
    pending = check(true)
      .catch(() => {
        stop.abort();
      })
      .finally(() => {
        pending = undefined;
      });
  }, 25_000);
  signal.addEventListener(
    "abort",
    () => {
      clearInterval(interval);
    },
    { once: true }
  );
  // A fixed refusal needs no new lease, but nothing may pass a pending
  // periodic check. A failed check closes the stream without a reply.
  const beforeRefusal = async () => {
    if (pending && auth.waitForConfirmation) {
      await pending;
    }
    signal.throwIfAborted();
  };
  const beforeOutput = async (attempt: AbortSignal) => {
    await confirmFresh(auth, attempt);
    await beforeRefusal();
    attempt.throwIfAborted();
    assertCurrent();
  };
  const assertCurrent = () => {
    signal.throwIfAborted();
    if ((pending && auth.waitForConfirmation) || auth.fresh?.() === false) {
      throw new StaleOwnerError();
    }
  };
  return {
    beforeRefusal,
    beforeOutput,
    assertCurrent,
    recheck: async () => {
      await check(false);
      await beforeOutput(signal);
      assertCurrent();
    },
  };
};
