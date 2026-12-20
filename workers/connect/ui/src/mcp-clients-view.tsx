// Per-agent bearer keys for iii's MCP door: each by its label and when it was added, with Revoke
// beside it (asked once), and a label field to create one. What a create or Revoke did, or why it
// could not, is said under the form. The bearer is never on the page.
import type { useConfirm } from "@iii-dev/console-ui";
import { LogoTile } from "console-blocks/blocks/brand-logos";
import { CopyButton } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import { Field, FieldError, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { Bot } from "lucide-react";
import { useId, useState } from "react";
import type { SubmitEvent } from "react";

import {
  ACCESS_PERMISSIONS,
  ACCESS_PURPOSE,
  ACCESS_SETUP,
  addressLine,
  NAME_NEEDED,
  madeLine,
  nameOf,
  revokeAfterAsking,
} from "./agents.ts";
import type { AgentEndpoint } from "./agents.ts";
import { QUIET } from "./look.ts";
import {
  agentsNotice,
  createMcpClient,
  mcpClients,
  revokeMcpClient,
} from "./state.ts";

const AgentSetup = ({ endpoint }: { endpoint: AgentEndpoint | undefined }) => {
  if (!endpoint || endpoint.state === "not_configured") {
    return <p className="text-sm">{addressLine(endpoint)}</p>;
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h3 className="text-sm font-medium">MCP server address</h3>
      <div className="bg-muted flex items-center gap-2 rounded-md p-2">
        <code className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere] select-all">
          {endpoint.url}
        </code>
        <CopyButton label="Copy MCP server address" value={endpoint.url} />
      </div>
      <p className={QUIET}>{ACCESS_SETUP}</p>
      <CreateKey endpoint={endpoint} />
    </div>
  );
};

const CreateKey = ({ endpoint }: { endpoint: AgentEndpoint }) => {
  const field = useId();
  const nameError = useId();
  const scope = useId();
  const creating = useAtomValue(createMcpClient).waiting;
  const create = useAtomSet(createMcpClient);
  const [label, setLabel] = useState("");
  const [unnamed, setUnnamed] = useState(false);
  const add = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating) {
      return;
    }
    const name = nameOf(label);
    setUnnamed(name === null);
    if (name !== null) {
      create({ label: name });
      setLabel("");
    }
  };
  return (
    <form
      aria-describedby={scope}
      className="flex flex-wrap items-end gap-2"
      noValidate
      onSubmit={add}
    >
      <div id={scope} className="flex w-full flex-col gap-2 text-sm">
        <p>{addressLine(endpoint)}</p>
        <p>{ACCESS_PERMISSIONS}</p>
      </div>
      <Field className="min-w-0 flex-1 basis-48" data-invalid={unnamed}>
        <FieldLabel htmlFor={field}>Key label</FieldLabel>
        <Input
          aria-describedby={unnamed ? nameError : undefined}
          aria-invalid={unnamed}
          autoComplete="off"
          id={field}
          onChange={(event) => {
            setLabel(event.currentTarget.value);
            setUnnamed(false);
          }}
          placeholder="Work laptop"
          value={label}
        />
        {unnamed && <FieldError id={nameError}>{NAME_NEEDED}</FieldError>}
      </Field>
      <Button aria-describedby={scope} aria-disabled={creating} type="submit">
        {creating ? "Creating…" : "Create key"}
      </Button>
    </form>
  );
};

export const McpClientsView = ({
  confirm,
}: {
  confirm: ReturnType<typeof useConfirm>["confirm"];
}) => {
  const shown = useAtomValue(mcpClients);
  const notice = useAtomValue(agentsNotice);
  const revoke = useAtomSet(revokeMcpClient);
  const clients = AsyncResult.isSuccess(shown) ? shown.value.clients : [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Agent access</h2>
        </CardTitle>
        <CardDescription>{ACCESS_PURPOSE}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {AsyncResult.isInitial(shown) && <output>Loading agent access…</output>}
        {AsyncResult.isFailure(shown) && (
          <p role="alert">
            Couldn’t load agent access. Reopen this page to try again.
          </p>
        )}
        {AsyncResult.isSuccess(shown) && (
          <AgentSetup
            endpoint={
              "endpoint" in shown.value ? shown.value.endpoint : undefined
            }
          />
        )}
        {notice !== null &&
          (notice.failed ? (
            <p
              className="text-destructive text-sm [overflow-wrap:anywhere]"
              role="alert"
            >
              {notice.text}
            </p>
          ) : (
            // Said out loud through the page's live region, so not a live region of its own.
            <p className="text-sm [overflow-wrap:anywhere]">{notice.text}</p>
          ))}
        {clients.length > 0 && (
          <ul className="flex flex-col divide-y rounded-lg border">
            {clients.map((client) => {
              const made = madeLine(client.made);
              return (
                <li className="flex items-center gap-3 p-3" key={client.id}>
                  <LogoTile logo={<Bot className="text-muted-foreground" />} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium [overflow-wrap:anywhere]">
                      {client.label}
                    </span>
                    {made !== null && <span className={QUIET}>{made}</span>}
                  </span>
                  <Button
                    aria-label={`Revoke ${client.label}`}
                    onClick={() => {
                      void revokeAfterAsking(client, confirm, revoke);
                    }}
                    size="sm"
                    variant="outline"
                  >
                    Revoke
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
};
