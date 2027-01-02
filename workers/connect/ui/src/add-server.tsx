import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { PlusIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { RowLogo } from "./connection-logo.tsx";
import type { ManualAccount, Proposal } from "./mcp-accounts.ts";
import { Refusal } from "./mcp-proposals.tsx";
import {
  ADDRESS_FORM,
  serverChanges,
  serverReply,
} from "./mcp-server-state.ts";
import type { ServerAdded, ServerProblem } from "./mcp-server-state.ts";
import { NEEDS_KEY, NO_SIGN_IN, signInSite } from "./mcp-server-words.ts";
import type { Reach } from "./needs-you.tsx";
import { ServerSignIn } from "./one-flow/server-sign-in.tsx";
import { Address } from "./server-address.tsx";
import type { OpenTab, Panels } from "./sign-in-tab.ts";
import { changeServer, pastedOnce } from "./state.ts";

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
    host?: string;
  }>();
  const [closed, setClosed] = useState<typeof open>();
  const send = useAtomSet(changeServer);
  const target = useRef<HTMLFieldSetElement>(null);
  const opener = useRef<Element | null>(null);
  const finalFocus = () => {
    const previous = opener.current;
    if (
      previous instanceof HTMLButtonElement &&
      previous.isConnected &&
      !previous.disabled
    ) {
      return previous;
    }
    return (
      target.current?.querySelector<HTMLButtonElement>(
        "button:not([disabled])"
      ) ?? target.current
    );
  };
  const handleBegin = () => {
    opener.current = document.activeElement;
    setOpen({ key: ADDRESS_FORM, reply: serverReply() });
  };
  return {
    open,
    target,
    finalFocus,
    closed,
    handleDismiss: () => {
      setClosed(undefined);
    },
    close: () => {
      setOpen(undefined);
    },
    leave: () => {
      setClosed(open);
      setOpen(undefined);
    },
    handleBegin,
    connect: (proposal: string, host: string) => {
      opener.current = document.activeElement;
      const reply = serverReply();
      send({ action: "add", proposal, console: consoleAddress(), reply });
      setOpen({ key: proposal, reply, host });
    },
    submit: (address: string) => {
      if (open !== undefined) {
        const host = signInSite(address)?.host;
        setOpen({ ...open, ...(host !== undefined && { host }) });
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

const useDialog = (add: AddProps["add"], locked: boolean) => {
  const changes = useAtomValue(serverChanges);
  const formId = useId();
  const { open } = add;
  const key = open?.key ?? ADDRESS_FORM;
  const form = key === ADDRESS_FORM;
  const { added, problem } = useAtomValue(open?.reply ?? CLOSED);
  const change = changes.get(key);
  const busy = change?.busy !== undefined && change.finished === undefined;
  const close = busy ? add.leave : add.close;
  const off = locked || change?.busy !== undefined;
  // A typed address still stands in its field until the server is added.
  const host = form && added === undefined ? undefined : open?.host;
  return { open, key, form, added, problem, busy, off, close, formId, host };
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
  const { open, key, form, added, problem, busy, off, close, formId, host } =
    useDialog(add, locked || !canAdd);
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
      {...(host !== undefined && { description: host })}
      finalFocus={add.finalFocus}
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
            // Let the dialog restore focus before handing it to the service.
            requestAnimationFrame(() => {
              show(id);
            });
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
  const { canAdd, add, locked, proposed } = props;
  const adding = useAtomValue(serverChanges).get(ADDRESS_FORM)?.busy === "add";
  const { problem } = useAtomValue(add.closed?.reply ?? CLOSED);
  // While its proposal is listed, the sentence stands there.
  const onRow = proposed.some(({ id }) => id === add.closed?.key);
  return (
    <>
      <fieldset
        className="flex min-w-0 flex-col items-start gap-2 outline-none"
        ref={add.target}
        aria-label="Add a server"
        tabIndex={-1}
      >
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
        {problem !== undefined && !onRow && (
          <div className="flex flex-wrap items-center gap-2">
            <Refusal problem={problem} show={props.show} />
            <Button size="sm" variant="outline" onClick={add.handleDismiss}>
              Dismiss
            </Button>
          </div>
        )}
      </fieldset>
      <ServerDialog {...props} />
    </>
  );
};
