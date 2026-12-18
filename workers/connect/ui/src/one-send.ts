// One send at a time for what hands on a credential. Two guards:
// - `sendsInFlight`, the page's, keyed by what is sent (its service, account and action): a row
//   or a sheet that is drawn again while its call is pending (another tab of the list chosen and
//   this one chosen back) finds the call still in flight and sends nothing more;
// - `useOneSend`, a form's own, so its button is inert from the click, before the page's state has
//   drawn again.
// Each is released when the call settles, however it settles; a page that goes takes its guard
// with it.
import { useRef, useState } from "react";

/** The page's sends in flight, by what each sends. */
export interface SendsInFlight {
  /** Whether a send of `key` is in flight now. */
  readonly has: (key: string) => boolean;
  /** Runs `work` unless a send of `key` is in flight; `key` is held until it settles. */
  readonly run: (key: string, work: () => Promise<void>) => Promise<void>;
}

/** The page's guard; `changed` runs whenever a send starts or settles, so rows can draw it. */
export const sendsInFlight = (changed: () => void): SendsInFlight => {
  const pending = new Set<string>();
  return {
    has: (key) => pending.has(key),
    run: async (key, work) => {
      if (pending.has(key)) {
        return;
      }
      pending.add(key);
      changed();
      await Promise.allSettled([work()]);
      pending.delete(key);
      changed();
    },
  };
};

/** What a send is keyed by: the action, then the service and account it is for. */
export const sendKey = (
  action: "app" | "key" | "input",
  ...parts: readonly string[]
): string => [action, ...parts].join("\u0000");

export const useOneSend = () => {
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  /** Whether a send is in flight now; a submit that finds one does nothing. */
  const inFlight = () => busyRef.current;
  /** Runs `work`, the form inert until it settles, however it settles. */
  const send = async (work: () => Promise<void>) => {
    busyRef.current = true;
    setBusy(true);
    await Promise.allSettled([work()]);
    busyRef.current = false;
    setBusy(false);
  };
  return { busy, inFlight, send };
};
