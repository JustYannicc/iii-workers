// The dialogs opened on one of the accounts: what its service still needs, and what its menu offers.
import type { ComponentProps } from "react";

import type { Give } from "../actions.ts";
import { appOf } from "../look.ts";
import type { AccountRow } from "../suites.ts";
import { EditApp } from "./edit-app.tsx";
import type { Entrance } from "./entrance.ts";
import { accountsFrom, appsFrom } from "./from-rows.ts";
import { MenuDialog } from "./menu-dialog.tsx";
import type { MenuDialogEntry, ShownRow } from "./menu-dialog.tsx";
import { NeedsDialog } from "./needs-dialog.tsx";
import type { Reviewed } from "./review.tsx";
import type { Given } from "./service.ts";

/** An account by connect's name for it, and the way in it uses. */
interface OpenedOn {
  readonly account: string;
  readonly way: string;
}

export interface ShownMenu extends OpenedOn {
  readonly entry: MenuDialogEntry;
}

/** What an account waits for: something its service needs, or the secret of its OAuth app. */
export interface Needs extends OpenedOn {
  readonly needs: "app" | "give";
}

/** What an account still needs from the person, once its button was pressed. */
const OpenNeeds = ({
  needs: { account, needs },
  ...props
}: Omit<ComponentProps<typeof NeedsDialog>, "row"> & {
  readonly needs: Needs;
}) => {
  const row = props.suite.accounts.find((each) => each.account === account);
  if (row === undefined) {
    return null;
  }
  return needs === "give" ? (
    <NeedsDialog {...props} row={row} />
  ) : (
    <EditApp
      editing={appOf(props.suite, row)?.ref}
      give={props.give}
      onClose={props.onClose}
      problem={props.problem ?? undefined}
      suite={props.suite}
    />
  );
};

/** The dialog of an account's menu, for the account it was opened on. */
const OpenMenu = ({
  onTurnOn,
  shown,
  ...props
}: Omit<ShownRow, "row"> & {
  readonly onTurnOn: (row: AccountRow, given: Given, seen: Reviewed) => void;
  readonly shown: ShownMenu;
}) => {
  const { suite } = props;
  const row = suite.accounts.find(({ account }) => account === shown.account);
  if (row === undefined) {
    return null;
  }
  const own = accountsFrom(suite).find(({ id }) => id === row.account);
  return (
    <MenuDialog
      {...props}
      app={appsFrom(suite).find(({ ref }) => ref === own?.app)}
      entry={shown.entry}
      onTurnOn={(given, seen) => {
        onTurnOn(row, given, seen);
      }}
      row={row}
    />
  );
};

/** Whichever of them is open. */
export const OpenOnAccount = ({
  entranceOf,
  give,
  logo,
  manage,
  needs,
  onClose,
  onTurnOn,
  shown,
}: Pick<ShownRow, "logo" | "manage" | "onClose"> & {
  readonly give: Give;
  readonly entranceOf: (way: string) => Entrance;
  readonly needs: Needs | undefined;
  readonly onTurnOn: (
    way: Entrance,
    row: AccountRow,
    given: Given,
    seen: Reviewed
  ) => void;
  readonly shown: ShownMenu | undefined;
}) => {
  if (shown === undefined) {
    if (needs === undefined) {
      return null;
    }
    const { problem, suite } = entranceOf(needs.way);
    return (
      <OpenNeeds
        give={give}
        logo={logo}
        needs={needs}
        onClose={onClose}
        problem={problem}
        suite={suite}
      />
    );
  }
  const way = entranceOf(shown.way);
  return (
    <OpenMenu
      logo={logo}
      manage={manage}
      onClose={onClose}
      onTurnOn={(row, given, seen) => {
        onTurnOn(way, row, given, seen);
      }}
      shown={shown}
      suite={way.suite}
    />
  );
};
