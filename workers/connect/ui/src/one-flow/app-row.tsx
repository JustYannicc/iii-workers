// The row of an installed app whose key is not given on this page: the same row, dialog and menu as
// any other. The dialog says where it is set up, with its settings one press away.
import { Button } from "console-blocks/ui/button";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom, useAtomValue, useBroadcasting } from "iii-effect-ui/react";
import { useState } from "react";

import { settingsOf } from "../app-settings.ts";
import { RowLogo } from "../connection-logo.tsx";
import { isVault } from "../keeper.ts";
import { useIsOld } from "../outdated.tsx";
import type { Installation } from "../page-lists.ts";
import { installationName } from "../service-list.ts";
import { checkInstalled, checkInstalledVault, installed } from "../state.ts";
import { Said } from "./app-form.tsx";
import { FlowRow } from "./flow-row.tsx";
import { opened } from "./flow.ts";
import { appAccountsFrom, appServiceFrom } from "./from-app.ts";

const nothing = () => {
  // Nothing is given in its dialog: it opens the settings.
};

export const AppRow = ({ app }: { readonly app: Installation }) => {
  // Only the vault has a check of its own. Any other app is asked by reading the list again.
  const [check, request] = useAtom(
    isVault(app) ? checkInstalledVault : checkInstalled
  );
  const listing = useAtomValue(installed);
  const locked = useIsOld(installed);
  const [open, setOpen] = useState<{ readonly own?: string }>();
  const name = installationName(app);
  const live = useBroadcasting();
  const service = appServiceFrom(app, name);
  const settings = settingsOf(app);
  const failed =
    !check.waiting &&
    !listing.waiting &&
    AsyncResult.isSuccess(check) &&
    !check.value;
  const checkNow = () => {
    setOpen(undefined);
    request(undefined);
  };
  return (
    <FlowRow
      accounts={appAccountsFrom(app, name, check.waiting, live)}
      dialog={{
        blockedAction: (
          <div className="flex gap-2">
            {settings !== undefined && (
              <Button
                aria-label={`Open ${name} settings`}
                nativeButton={false}
                onClick={() => {
                  setOpen(undefined);
                }}
                render={<a href={settings}>Open settings</a>}
              />
            )}
            {app.status !== undefined && (
              <Button onClick={checkNow} variant="outline">
                Check again
              </Button>
            )}
          </div>
        ),
        onClose: () => {
          setOpen(undefined);
        },
        onConnect: nothing,
        onHappen: nothing,
      }}
      flow={open && opened(service, [])}
      locked={locked}
      logo={<RowLogo service={app.worker} />}
      now={0}
      onAdd={() => {
        setOpen({});
      }}
      onFix={({ id, status }) => {
        if (status.fix?.does === "sign-in") {
          setOpen({ own: id });
        } else {
          checkNow();
        }
      }}
      onMenu={({ id }) => {
        setOpen({ own: id });
      }}
      own={open?.own}
      service={service}
    >
      <Said
        said={
          failed ? "The check failed. This is what was last known." : undefined
        }
      />
    </FlowRow>
  );
};
