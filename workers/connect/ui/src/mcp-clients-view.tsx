// The clients of iii's MCP door, one per coding agent: each by its label and when it was added,
// Revoke beside it (asked once), and a label field to add one. What an add or a Revoke did, or why
// it could not, is said under the form. The bearer is never on the page, nor where it is kept.
import { useConfirm } from "@iii-dev/console-ui";
import { LogoTile } from "console-blocks/blocks/brand-logos";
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

import { NAME_NEEDED, madeLine, nameOf, revokeAfterAsking } from "./agents.ts";
import { QUIET } from "./look.ts";
import {
  agentsNotice,
  createMcpClient,
  mcpClients,
  revokeMcpClient,
} from "./state.ts";

export const McpClientsView = () => {
  const field = useId();
  const nameError = useId();
  const shown = useAtomValue(mcpClients);
  const notice = useAtomValue(agentsNotice);
  const create = useAtomSet(createMcpClient);
  const revoke = useAtomSet(revokeMcpClient);
  const { confirm, dialog } = useConfirm();
  const [label, setLabel] = useState("");
  const [unnamed, setUnnamed] = useState(false);
  const clients = AsyncResult.isSuccess(shown) ? shown.value.clients : [];
  const add = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = nameOf(label);
    setUnnamed(name === null);
    if (name !== null) {
      create({ label: name });
      setLabel("");
    }
  };
  return (
    <Card>
      {dialog}
      <CardHeader>
        <CardTitle>
          <h2>Coding agents</h2>
        </CardTitle>
        <CardDescription>
          Each agent you add here, such as Claude Code or Codex on a laptop, can
          use iii on this server.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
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
        <form
          className="flex flex-wrap items-end gap-2"
          noValidate
          onSubmit={add}
        >
          <Field className="min-w-0 flex-1 basis-48" data-invalid={unnamed}>
            <FieldLabel htmlFor={field}>Name, such as laptop</FieldLabel>
            <Input
              aria-describedby={unnamed ? nameError : undefined}
              aria-invalid={unnamed}
              autoComplete="off"
              id={field}
              onChange={(event) => {
                setLabel(event.currentTarget.value);
                setUnnamed(false);
              }}
              value={label}
            />
            {unnamed && <FieldError id={nameError}>{NAME_NEEDED}</FieldError>}
          </Field>
          <Button type="submit">Add an agent</Button>
        </form>
        {notice !== null &&
          (notice.failed ? (
            <p className="text-destructive text-sm" role="alert">
              {notice.text}
            </p>
          ) : (
            // Said out loud through the page's live region, so not a live region of its own.
            <p className={QUIET}>{notice.text}</p>
          ))}
      </CardContent>
    </Card>
  );
};
