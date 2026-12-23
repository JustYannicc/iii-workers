// A dialog belongs to its service's row, and a row leaves its tab once its service does: its first
// account connected, say. While a dialog of the row is open, the row stays where the person pressed.
import { createContext, useCallback, useContext, useEffect } from "react";
import type { ReactNode } from "react";

type Hold = (open: boolean) => void;

const HoldContext = createContext<Hold>(() => {
  // Drawn outside a list, nothing takes the row away.
});

export const HoldsRow = ({
  children,
  name,
  onHold,
}: {
  readonly children: ReactNode;
  readonly name: string;
  readonly onHold: (name: string, open: boolean) => void;
}) => {
  const hold = useCallback<Hold>(
    (open) => {
      onHold(name, open);
    },
    [name, onHold]
  );
  return <HoldContext value={hold}>{children}</HoldContext>;
};

/** Keeps the row this is drawn in while `open`. */
export const useHoldsRow = (open: boolean): void => {
  const hold = useContext(HoldContext);
  useEffect(() => {
    if (!open) {
      return;
    }
    hold(true);
    return () => {
      hold(false);
    };
  }, [hold, open]);
};
