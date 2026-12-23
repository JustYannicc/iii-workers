// The console's own question, supplied at runtime.
import type { useConfirm } from "@iii-dev/console-ui";
import { createContext, useContext } from "react";

interface Dialogs {
  readonly confirm: ReturnType<typeof useConfirm>["confirm"];
}

export const RowDialogs = createContext<Dialogs | null>(null);

export const useRowDialogs = () => {
  const dialogs = useContext(RowDialogs);
  if (dialogs === null) {
    throw new Error("The page needs the console's confirmation controls.");
  }
  return dialogs;
};
