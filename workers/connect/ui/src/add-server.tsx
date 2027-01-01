import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { Field, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { PlusIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { RowLogo } from "./connection-logo.tsx";
import type { ManualAccount, Proposal } from "./mcp-accounts.ts";
import { Refusal } from "./mcp-proposals.tsx";
import {
  EXAMPLE,
  NEEDS_KEY,
  NO_SIGN_IN,
  WILL_ASK,
} from "./mcp-server-words.ts";
import type { Reach } from "./needs-you.tsx";
import { ServerSignIn } from "./one-flow/server-sign-in.tsx";
import { typed } from "./one-flow/typed.ts";
import type { OpenTab, Panels } from "./sign-in-tab.ts";
import {
  ADDRESS_FORM,
  changeServer,
  pastedOnce,
  serverChanges,
  serverReply,
} from "./state.ts";
import type { ServerAdded, ServerProblem } from "./state.ts";

interface Settings {
  readonly openingSettings: () => void;
  readonly panels: Panels | undefined;
}

export const OpenSettings = ({
  disabled,
  openingSettings,
  panels,
  server,
}: Settings & {
  readonly disabled: boolean;
  readonly server: string;
}) =>
  panels === undefined ? null : (
    <Button
      aria-label={`Open settings for ${server}`}
      disabled={disabled}
      onClick={() => {
        openingSettings();
        panels.open({ context: { server }, pageId: "mcp-client-servers" });
      }}
      size="sm"
      variant="outline"
    >
      Open settings
    </Button>
  );

// The form belongs to one pane. The press and the read that follows it belong to all of them.
export const useAddServer = (consoleAddress: () => string) => {
  const [open, setOpen] = useState<{
    key: string;
    reply: ReturnType<typeof serverReply>;
  }>();
  const send = useAtomSet(changeServer);
  const handleBegin = () => {
    setOpen({ key: ADDRESS_FORM, reply: serverReply() });
  };
  return {
    open,
    close: () => {
      setOpen(undefined);
    },
    handleBegin,
    connect: (proposal: string) => {
      const reply = serverReply();
      send({ action: "add", proposal, console: consoleAddress(), reply });
      setOpen({ key: proposal, reply });
    },
    submit: (address: string) => {
      if (open !== undefined) {
        send({
          action: "add",
          address: pastedOnce(address),
          console: consoleAddress(),
          reply: open.reply,
        });
      }
    },
  };
};

const CLOSED = serverReply();

const Address = ({
  busy,
  formId,
  locked,
  problem,
  show,
  submit,
}: {
  readonly busy: boolean;
  readonly formId: string;
  readonly locked: boolean;
  readonly problem: ServerProblem | undefined;
  readonly show: Reach["show"];
  readonly submit: (address: string) => void;
}) => {
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const description = useId();
  // The kit puts focus on Close when a dialog opens.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      field.current?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);
  const [edited, setEdited] = useState(true);
  const refusal = edited ? undefined : problem;
  return (
    <form
      id={formId}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!locked && !busy) {
          setEdited(false);
          submit(typed(new FormData(event.currentTarget), "address"));
        }
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>Address of the MCP server</FieldLabel>
        <Input
          aria-describedby={description}
          aria-invalid={refusal !== undefined}
          autoComplete="off"
          disabled={busy}
          id={id}
          name="address"
          onInput={() => {
            setEdited(true);
          }}
          placeholder={EXAMPLE}
          ref={field}
          type="url"
        />
        <div className="flex flex-col items-start gap-2" id={description}>
          {refusal === undefined ? (
            <p className="text-muted-foreground">{WILL_ASK}</p>
          ) : (
            <Refusal problem={refusal} show={show} />
          )}
        </div>
      </Field>
    </form>
  );
};

interface AddProps extends Settings {
  readonly add: ReturnType<typeof useAddServer>;
  readonly canAdd: boolean;
  readonly locked: boolean;
  readonly manual: readonly ManualAccount[];
  readonly proposed: readonly Proposal[];
  readonly openTab: OpenTab;
  readonly show: Reach["show"];
}

const AfterAdd = ({
  added,
  manual,
  locked,
  openTab,
  openingSettings,
  panels,
  close,
}: Omit<AddProps, "add" | "canAdd" | "show" | "proposed"> & {
  readonly added: ServerAdded;
  readonly close: () => void;
}) => (
  <>
    {added.next === "sign_in" && (
      <ServerSignIn
        account={manual.find(({ server }) => server === added.server)}
        added={added}
        locked={locked}
        openTab={openTab}
      />
    )}
    {added.next === "none" && <output>{NO_SIGN_IN}</output>}
    {added.next === "needs_key" && (
      <>
        <output>{NEEDS_KEY}</output>
        <OpenSettings
          disabled={locked}
          openingSettings={() => {
            close();
            openingSettings();
          }}
          panels={panels}
          server={added.server}
        />
      </>
    )}
  </>
);

// A refusal belongs on the proposal. If the read took that row away, keep
// the sentence alone until the person has seen it.
const MissingProposal = ({
  id,
  problem,
  proposed,
  show,
  close,
}: Pick<AddProps, "proposed" | "show"> & {
  readonly id: string;
  readonly problem: ServerProblem;
  readonly close: () => void;
}) => {
  const current = useAtomValue(serverChanges).get(id);
  if (current?.problem !== problem || proposed.some((row) => row.id === id)) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Refusal problem={problem} show={show} />
      <Button onClick={close} size="sm" variant="outline">
        Dismiss
      </Button>
    </div>
  );
};

const ServerDialog = ({
  add,
  canAdd,
  locked,
  manual,
  openTab,
  openingSettings,
  panels,
  proposed,
  show,
}: AddProps) => {
  const changes = useAtomValue(serverChanges);
  const formId = useId();
  const { close, open } = add;
  const key = open?.key ?? ADDRESS_FORM;
  const form = key === ADDRESS_FORM;
  const { added, problem } = useAtomValue(open?.reply ?? CLOSED);
  const busy = changes.get(key)?.busy !== undefined;
  const off = locked || !canAdd || busy;
  const leave = added === undefined ? "Cancel" : "Done";
  if (open === undefined) {
    return null;
  }
  if (!form && problem !== undefined) {
    return (
      <MissingProposal
        id={key}
        problem={problem}
        proposed={proposed}
        show={show}
        close={close}
      />
    );
  }
  return (
    <Dialog
      footer={
        <>
          <Button onClick={close} variant="ghost">
            {busy ? "Close" : leave}
          </Button>
          {added === undefined && (
            <Button disabled={off || !form} form={formId} type="submit">
              {busy ? "Adding…" : "Connect"}
            </Button>
          )}
        </>
      }
      logo={<RowLogo service="mcp-client" />}
      onClose={close}
      open
      title="Add a server"
    >
      {form && added === undefined && (
        <Address
          busy={busy}
          formId={formId}
          locked={off}
          problem={busy ? undefined : problem}
          show={(id) => {
            close();
            show(id);
          }}
          submit={add.submit}
        />
      )}
      {added !== undefined && (
        <AfterAdd
          added={added}
          manual={manual}
          locked={locked}
          openTab={openTab}
          openingSettings={openingSettings}
          panels={panels}
          close={close}
        />
      )}
    </Dialog>
  );
};

export const AddServer = (props: AddProps) => {
  const { canAdd, add, locked } = props;
  const adding = useAtomValue(serverChanges).get(ADDRESS_FORM)?.busy === "add";
  return (
    <>
      {canAdd && (
        <Button
          className="self-start"
          disabled={locked || adding}
          onClick={add.handleBegin}
          variant="outline"
        >
          <PlusIcon aria-hidden data-icon="inline-start" />
          {adding ? "Adding…" : "Add a server"}
        </Button>
      )}
      <ServerDialog {...props} />
    </>
  );
};
