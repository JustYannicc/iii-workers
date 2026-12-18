// The clients of iii's MCP door, one per coding agent: each with its label and where its bearer is
// kept, Revoke beside it, and a label field to add one. The bearer is never on the page: connect
// writes it straight to the secret store, and the person copies it from there into the agent.
import { Button, Card, Input } from "@iii-dev/console-ui";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom, useAtomValue } from "iii-effect-ui/react";
import { useId, useState } from "react";
import type { SubmitEvent } from "react";

import { bearerName } from "../../src/mcp-client-names.ts";
import { createMcpClient, mcpClients, revokeMcpClient } from "./state.ts";

export const McpClientsView = () => {
  const heading = useId();
  const field = useId();
  const shown = useAtomValue(mcpClients);
  const [made, create] = useAtom(createMcpClient);
  const [, revoke] = useAtom(revokeMcpClient);
  const [label, setLabel] = useState("");
  const clients = AsyncResult.isSuccess(shown) ? shown.value.clients : [];
  const add = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (label.trim() !== "") {
      create({ label: label.trim() });
      setLabel("");
    }
  };
  const where = AsyncResult.isSuccess(made)
    ? bearerName(made.value.id)
    : undefined;
  return (
    <section aria-labelledby={heading} className="connect-ui-suite">
      <div className="connect-ui-suite-head">
        <h3 className="connect-ui-suite-name" id={heading}>
          Coding agents on iii&rsquo;s MCP door
        </h3>
      </div>
      <Card>
        {clients.length > 0 && (
          <ul className="connect-ui-account-list">
            {clients.map((client) => (
              <li className="connect-ui-account" key={client.id}>
                <div className="connect-ui-account-head">
                  <span className="connect-ui-account-name">
                    {client.label}
                  </span>
                  <Button
                    aria-label={`Revoke ${client.label}`}
                    onClick={() => {
                      revoke({ id: client.id });
                    }}
                    size="sm"
                    variant="secondary"
                  >
                    Revoke
                  </Button>
                </div>
                <p className="connect-ui-quiet">
                  Its key is in your secret store, under {bearerName(client.id)}
                  .
                </p>
              </li>
            ))}
          </ul>
        )}
        <form className="connect-ui-give" onSubmit={add}>
          <label className="connect-ui-label" htmlFor={field}>
            A name for the agent, such as laptop
          </label>
          <Input id={field} onChange={setLabel} value={label} />
          <div className="connect-ui-add-row">
            <Button size="sm" type="submit" variant="primary">
              Add an agent
            </Button>
          </div>
          {where !== undefined && (
            <output className="connect-ui-note">
              Its key was made and is in your secret store, under {where}. Copy
              it from there into the agent.
            </output>
          )}
        </form>
      </Card>
    </section>
  );
};
