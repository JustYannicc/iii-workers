// The console supplies these at runtime. Each suite hosts its own confirmation.
import type { ConfirmDialog, useConfirm } from "@iii-dev/console-ui";
import { createContext, useContext } from "react";

interface Dialogs {
  readonly confirm: ReturnType<typeof useConfirm>["confirm"];
  readonly ConfirmDialog: typeof ConfirmDialog;
}

export const RowDialogs = createContext<Dialogs | null>(null);

export const useRowDialogs = () => {
  const dialogs = useContext(RowDialogs);
  if (dialogs === null) {
    throw new Error(
      "An account row needs the console's confirmation controls."
    );
  }
  return dialogs;
};
