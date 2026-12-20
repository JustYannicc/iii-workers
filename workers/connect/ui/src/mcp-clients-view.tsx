// The clients of iii's MCP door, one per coding agent: each by its label, Revoke beside it, and a
// label field to add one. The bearer is never on the page, nor where it is kept.
import { LogoTile } from "console-blocks/blocks/brand-logos";
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import { Field, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { Bot } from "lucide-react";
import { useId, useState } from "react";
import type { SubmitEvent } from "react";

import { createMcpClient, mcpClients, revokeMcpClient } from "./state.ts";

export const McpClientsView = () => {
  const field = useId();
  const shown = useAtomValue(mcpClients);
  const [made, create] = useAtom(createMcpClient);
  const revoke = useAtomSet(revokeMcpClient);
  const [label, setLabel] = useState("");
  const clients = AsyncResult.isSuccess(shown) ? shown.value.clients : [];
  const add = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (label.trim() !== "") {
      create({ label: label.trim() });
      setLabel("");
    }
  };
  return (
    <Card>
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
            {clients.map((client) => (
              <li className="flex items-center gap-3 p-3" key={client.id}>
                <LogoTile logo={<Bot className="text-muted-foreground" />} />
                <span className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">
                  {client.label}
                </span>
                <Button
                  aria-label={`Revoke ${client.label}`}
                  onClick={() => {
                    revoke({ id: client.id });
                  }}
                  size="sm"
                  variant="outline"
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex flex-wrap items-end gap-2"
          noValidate
          onSubmit={add}
        >
          <Field className="min-w-0 flex-1 basis-48">
            <FieldLabel htmlFor={field}>Name, such as laptop</FieldLabel>
            <Input
              autoComplete="off"
              id={field}
              onChange={(event) => {
                setLabel(event.currentTarget.value);
              }}
              value={label}
            />
          </Field>
          <Button type="submit">Add an agent</Button>
        </form>
        {/* Where the key is kept, never its name: showing it once is connect's to add. */}
        {AsyncResult.isSuccess(made) && (
          <output className="text-muted-foreground text-sm">
            Its key is kept here for this agent, and this page can&rsquo;t hand
            it over yet. Ask whoever runs this server to give it to the agent.
          </output>
        )}
      </CardContent>
    </Card>
  );
};
