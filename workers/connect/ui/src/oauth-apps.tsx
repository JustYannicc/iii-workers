import { Button } from "console-blocks/ui/button";
import { FieldError } from "console-blocks/ui/field";
import { useContext, useId, useState } from "react";

import { appSend } from "./actions.ts";
import type { Give } from "./actions.ts";
import { AppForm } from "./app-needed.tsx";
import { done, QUIET } from "./look.ts";
import { PaneContext } from "./pane-visible.ts";
import { RedirectRow } from "./redirect-uris.tsx";
import { FormFrame, idleFor, KIT_CONTROLS } from "./sheets.tsx";
import type { AppRedirects, OAuthApp, SuiteRow } from "./suites.ts";

interface Props {
  suite: SuiteRow;
  give: Give;
  problem: string | null;
}

const ClientRow = ({
  client,
  pending,
  onEdit,
  onRemove,
}: {
  client: OAuthApp;
  pending: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) => {
  const [confirming, setConfirming] = useState(false);
  const bound = client.accounts.length > 0;
  return (
    <li className="flex min-w-0 flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-40 [overflow-wrap:anywhere]">
          <span className="text-sm font-medium">{client.name}</span>
          {client.isDefault && (
            <span className={QUIET}>
              {client.site === undefined ? " · Default" : " · Site default"}
            </span>
          )}
          {client.site !== undefined && <p className={QUIET}>{client.site}</p>}
          <p className={QUIET}>
            Client ID <code>{client.clientId}</code>
          </p>
        </div>
        <Button
          aria-label={`Edit ${client.name}`}
          disabled={pending}
          onClick={onEdit}
          size="sm"
          variant="outline"
        >
          Edit
        </Button>
        {!bound && !confirming && (
          <Button
            aria-label={`Remove ${client.name}`}
            disabled={pending}
            onClick={() => {
              setConfirming(true);
            }}
            size="sm"
            variant="ghost"
          >
            Remove
          </Button>
        )}
      </div>
      <p className={QUIET}>
        {bound
          ? `Used by ${client.accounts.join(", ")}`
          : "No accounts use this client."}
      </p>
      {!client.secretSet && (
        <p className="text-sm">
          {client.ref === "legacy"
            ? "No secret stored (older client): add one with Edit"
            : "No secret saved. Use Edit to add one."}
        </p>
      )}
      {!client.usable && (
        <p className={QUIET}>
          This client belongs to a previous sign-in address.
        </p>
      )}
      {!bound && confirming && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            Remove {client.name} from this list? Its saved secret will remain on
            the server.
          </span>
          <Button
            disabled={pending}
            size="sm"
            variant="outline"
            onClick={() => {
              setConfirming(false);
            }}
          >
            Cancel
          </Button>
          <Button
            disabled={pending}
            size="sm"
            variant="destructive"
            onClick={() => {
              setConfirming(false);
              onRemove();
            }}
          >
            Remove client
          </Button>
        </div>
      )}
    </li>
  );
};

type Editor = { kind: "add" } | { kind: "edit"; ref: string };

const ClientManager = ({
  suite,
  give,
  problem,
  setup,
}: Props & { setup: AppRedirects }) => {
  const pane = useContext(PaneContext);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [answered, setAnswered] = useState<Editor | null>(null);
  const { clients = [] } = suite;
  const [first] = clients;
  const client =
    editor?.kind === "edit"
      ? clients.find((item) => item.ref === editor.ref)
      : undefined;
  if (answered !== null) {
    setAnswered(null);
    if (answered === editor && problem === null) {
      setEditor(null);
    }
  }
  if (editor?.kind === "edit" && client === undefined) {
    setEditor(null);
  }
  const pending = give.pending(appSend(suite));
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {first === undefined ? (
          <span className={QUIET}>
            You can sign in without adding a client. Add one to use your own
            OAuth app for new sign-ins.
          </span>
        ) : (
          <span className="text-sm font-medium">Apps used to sign in</span>
        )}
        {suite.newApp !== undefined && (
          <Button
            disabled={pending}
            onClick={() => {
              setEditor({ kind: "add" });
            }}
            size="sm"
            variant="outline"
          >
            {first === undefined ? "Add client" : "Add another client"}
          </Button>
        )}
      </div>
      {first !== undefined && (
        <ul className="divide-y">
          {clients.map((item) => (
            <ClientRow
              key={item.ref}
              client={item}
              pending={pending}
              onEdit={() => {
                setEditor({ kind: "edit", ref: item.ref });
              }}
              onRemove={() => {
                void give.removeApp(suite, item.ref);
              }}
            />
          ))}
        </ul>
      )}
      <FormFrame
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditor(null);
          }
        }}
        title={
          client === undefined
            ? `Add a client for ${suite.name}`
            : `Edit ${client.name}${client.site === undefined ? "" : ` at ${client.site}`}`
        }
      >
        <AppForm
          key={
            client === undefined
              ? "new"
              : JSON.stringify([client.ref, client.name, client.clientId])
          }
          client={client}
          firstClient={suite.givenApp === undefined}
          onlyClient={first === undefined}
          controls={KIT_CONTROLS}
          idleMs={idleFor(pane)}
          name={suite.name}
          needs={client?.redirects ?? setup}
          pending={pending}
          footer={problem === null ? null : <FieldError>{problem}</FieldError>}
          onSave={async (app) => {
            await give.saveApp(suite, app);
            setAnswered(editor);
          }}
        />
      </FormFrame>
    </>
  );
};

const Clients = (props: Props) => {
  const { suite } = props;
  const first = suite.clients?.[0];
  const setup = suite.newApp ?? first?.redirects;
  return (
    <>
      {setup !== undefined &&
        (first !== undefined || suite.notYet === undefined) && (
          <div className="flex min-w-0 flex-col gap-2 pb-4 @md:pl-13">
            <ClientManager {...props} setup={setup} />
          </div>
        )}
      <RedirectRow suite={suite} Copy={KIT_CONTROLS.Copy} />
    </>
  );
};

/**
 * A suite's OAuth clients and redirect addresses: open while an app is still needed, folded behind
 * one line once one is saved, so an app never reads as an account. Folded, they stay drawn and
 * hidden, so a form open over the page is not lost when the suite's state changes meanwhile.
 */
export const OAuthApps = (props: Props) => {
  const { problem, suite } = props;
  const [open, setOpen] = useState(false);
  const id = useId();
  const hasSetup =
    suite.clients?.[0] !== undefined ||
    suite.givenApp !== undefined ||
    suite.newApp !== undefined;
  if (!hasSetup) {
    return <RedirectRow suite={suite} Copy={KIT_CONTROLS.Copy} />;
  }
  // A refused sign-in is often the app's: how it is set up is then shown beside why.
  const folds =
    suite.needsApp === undefined &&
    problem === null &&
    (suite.clients?.[0] !== undefined ||
      (done(suite) && !suite.accounts.some((row) => row.needsPerson)));
  return (
    <>
      {folds && (
        <div className="pb-2 @md:pl-13">
          <Button
            aria-controls={id}
            aria-expanded={open}
            aria-label={`Sign-in setup for ${suite.name}`}
            className="text-muted-foreground -ml-2.5"
            onClick={() => {
              setOpen(!open);
            }}
            size="sm"
            variant="ghost"
          >
            Sign-in setup
          </Button>
        </div>
      )}
      <div hidden={folds && !open} id={id}>
        <Clients {...props} />
      </div>
    </>
  );
};
