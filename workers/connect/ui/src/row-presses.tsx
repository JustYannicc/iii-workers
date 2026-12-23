// What Sign in again does for each account on the page, by its service and its id. Its row says it, so
// that the list at the top does the very same.
import { createContext, useContext, useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";

type Press = () => void;

interface Presses {
  /** Does what the account's row would: nothing where it offers no sign-in now. */
  readonly press: (service: string, account: string) => void;
  readonly set: (
    service: string,
    account: string,
    press: Press | undefined
  ) => void;
}

const keyOf = (service: string, account: string) =>
  JSON.stringify([service, account]);

const nothing = () => {
  // Drawn outside the page, nothing else presses a row.
};

const PressContext = createContext<Presses>({
  press: nothing,
  set: nothing,
});

export const RowPresses = ({ children }: { readonly children: ReactNode }) => {
  const known = useRef(new Map<string, Press>());
  const presses = useMemo<Presses>(
    () => ({
      press: (service, account) => {
        known.current.get(keyOf(service, account))?.();
      },
      set: (service, account, press) => {
        const key = keyOf(service, account);
        if (press === undefined) {
          known.current.delete(key);
        } else {
          known.current.set(key, press);
        }
      },
    }),
    []
  );
  return <PressContext value={presses}>{children}</PressContext>;
};

export const usePressRow = (): Presses["press"] =>
  useContext(PressContext).press;

/** Says what Sign in again does for an account, while its row offers it. */
export const useRowPress = (
  service: string,
  account: string,
  press: Press | undefined
): void => {
  const { set } = useContext(PressContext);
  useEffect(() => {
    set(service, account, press);
    return () => {
      set(service, account, undefined);
    };
  }, [account, press, service, set]);
};
