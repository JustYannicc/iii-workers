import { AccessVerificationError } from "access/client";

// A stale writer cannot validate a key. A replacement key would not help.
export class StaleOwnerError extends Error {
  override readonly name = "StaleOwnerError";
}

export interface StreamAuthority {
  readonly recheck: (signal: AbortSignal) => Promise<void>;
  readonly fresh?: () => boolean;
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
    try {
      await auth.recheck(
        periodic ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : signal
      );
    } catch (error) {
      if (
        signal.aborted ||
        !auth.waitForConfirmation ||
        auth.fresh?.() !== false ||
        (error instanceof AccessVerificationError &&
          error.reason !== "unavailable")
      ) {
        throw error;
      }
      // A suspension interrupted a read. Reverify after renewal. Never
      // retry a denial or a credential exchange.
      await check(periodic);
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
  const beforeOutput = async (attempt: AbortSignal) => {
    await confirmFresh(auth, attempt);
    if (pending && auth.waitForConfirmation) {
      await pending;
    }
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
    beforeOutput,
    assertCurrent,
    recheck: async () => {
      await check(false);
      await beforeOutput(signal);
      assertCurrent();
    },
  };
};
