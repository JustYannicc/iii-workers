// The sign-in panel's state in React: the flow (sign-in-flow.ts) and the calls that move it
// (sign-in-driver.ts), plus the timer that asks the proxy again while it says "wait".
import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import type { GatewayApi } from "./api.ts";
import { signInDriver } from "./sign-in-driver.ts";
import type { SignInDriver } from "./sign-in-driver.ts";
import { idle, nextCheckIn, signInStep } from "./sign-in-flow.ts";
import type { SignInFlow } from "./sign-in-flow.ts";
import type { SignInProvider } from "./types.ts";

export interface SignIn {
  readonly flow: SignInFlow;
  readonly start: (provider: SignInProvider) => void;
  readonly setAddress: (value: string) => void;
  readonly finish: () => void;
  readonly check: () => void;
  readonly cancel: () => void;
}

// The driver shows a failed call in the flow itself; anything else that rejects is a bug, so it
// goes to the browser's error reporting instead of disappearing.
const settled = (work: Promise<void>) => {
  work.catch(reportError);
};

export const useSignIn = (api: GatewayApi, onSignedIn: () => void): SignIn => {
  const [flow, dispatch] = useReducer(signInStep, idle);
  const current = useRef(flow);
  current.current = flow;
  const latest = useRef({ api, onSignedIn });
  latest.current = { api, onSignedIn };
  const [driver] = useState<SignInDriver>(() =>
    signInDriver({
      calls: () => latest.current.api,
      dispatch,
      onSignedIn: () => {
        latest.current.onSignedIn();
      },
      read: () => current.current,
    })
  );

  const start = useCallback(
    (provider: SignInProvider) => {
      settled(driver.start(provider));
    },
    [driver]
  );
  const finish = useCallback(() => {
    settled(driver.finish());
  }, [driver]);
  const check = useCallback(() => {
    settled(driver.check());
  }, [driver]);
  const cancel = useCallback(() => {
    settled(driver.cancel());
  }, [driver]);
  const setAddress = useCallback((value: string) => {
    dispatch({ type: "address", value });
  }, []);

  // While the proxy says "wait", ask again now and then, never more often than AUTO_CHECK_MS.
  const delay = nextCheckIn(flow);
  useEffect(() => {
    const timer = delay === null ? undefined : setTimeout(check, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [check, delay, flow]);

  // Leaving the page leaves no sign-in open on the proxy.
  useEffect(
    () => () => {
      settled(driver.abandon());
    },
    [driver]
  );

  return { cancel, check, finish, flow, setAddress, start };
};
