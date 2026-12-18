// One send at a time for a form that hands on a credential: from the click until the call
// settles, its button is inert and a second submit does nothing, so one paste is never sent
// twice. The guard is a ref, checked before anything is read, as well as the button's state,
// which takes a render to show.
import { useRef, useState } from "react";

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
