// The form of one OAuth app, to add it or change it: from the page's list of apps, and from an account
// whose app lost its secret.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { useEffect, useId, useState } from "react";

import { appSend } from "../actions.ts";
import type { Give } from "../actions.ts";
import { SuiteLogo } from "../suite-logo.tsx";
import type { SuiteRow } from "../suites.ts";
import { AppForm, Said } from "./app-form.tsx";
import { appsFrom, serviceFrom } from "./from-rows.ts";
import type { AppGiven } from "./service.ts";
import { appInputFrom, flowNow } from "./to-connect.ts";
import type { Open } from "./to-connect.ts";

export const EditApp = ({
  editing,
  give,
  onClose,
  problem,
  suite,
}: {
  /** The app's ref; none for a new one. */
  readonly editing: string | undefined;
  readonly give: Give;
  readonly onClose: () => void;
  readonly problem: string | undefined;
  readonly suite: SuiteRow;
}) => {
  const formId = useId();
  const apps = appsFrom(suite);
  const [open, setOpen] = useState<Open>(() => ({
    flow: { leftOut: [], step: { at: "app" } },
    own: undefined,
  }));
  const { flow, savingApp } = flowNow({
    apps,
    open,
    problem: problem ?? null,
    sending: give.pending(appSend(suite)),
    suite,
    wait: undefined,
  });
  // Saved: the lists have it, and the form is done.
  const done = open.saving !== undefined && flow?.step.at === "ask";
  useEffect(() => {
    if (done) {
      onClose();
    }
  }, [done, onClose]);
  const app = apps.find(({ ref }) => ref === editing);
  const save = (given: AppGiven) => {
    setOpen({
      ...open,
      saving:
        editing === undefined
          ? { refs: apps.map(({ ref }) => ref) }
          : { editing },
    });
    void give.saveApp(suite, appInputFrom(suite, apps, given, editing));
  };
  return (
    <Dialog
      footer={
        <>
          <Button onClick={onClose} variant="ghost">
            Cancel
          </Button>
          <Button disabled={savingApp} form={formId} type="submit">
            Save
          </Button>
        </>
      }
      logo={<SuiteLogo suite={suite} />}
      onClose={onClose}
      open
      title={app === undefined ? "Add OAuth app" : `Edit ${app.name}`}
    >
      <AppForm
        editing={app}
        formId={formId}
        onSave={save}
        others={apps.length > 1}
        service={serviceFrom(suite)}
      />
      <Said said={flow?.step.at === "app" ? flow.step.said : undefined} />
    </Dialog>
  );
};
