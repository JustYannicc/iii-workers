// Per-agent bearer keys for iii's MCP door: each by its label and when it was added, with Revoke
// beside it (asked once), and a link to connect's own page, where a person makes one. A console page
// never makes or shows a key.
import type { useConfirm } from "@iii-dev/console-ui";
import { LogoTile } from "console-blocks/blocks/brand-logos";
import { CopyButton } from "console-blocks/blocks/settings";
import { Button, buttonVariants } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { Bot, ExternalLink } from "lucide-react";

import type { mcpClientsShown } from "../../src/contracts.ts";
import {
  ACCESS_PERMISSIONS,
  ACCESS_PURPOSE,
  ACCESS_SETUP,
  addressLine,
  limitLine,
  madeLine,
  NAMED_AT_ONCE,
  noKeyLine,
  revokeAfterAsking,
} from "./agents.ts";
import { QUIET } from "./look.ts";
import { agentsNotice, mcpClients, revokeMcpClient } from "./state.ts";

type Shown = typeof mcpClientsShown.output.Type;

const CreateKey = ({ create }: { create: Shown["create"] | undefined }) => {
  const why = noKeyLine(create);
  if (create?.state !== "open") {
    return <p className="text-sm">{why}</p>;
  }
  return (
    <a
      className={buttonVariants({ className: "w-fit" })}
      href={create.url}
      rel="noopener noreferrer"
      target="_blank"
    >
      <ExternalLink aria-hidden data-icon="inline-start" />
      Create key
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
};

/** What a key may use: everything, or its list, opened to the full when it is a long one. */
const Limit = ({
  functions,
}: {
  functions: Shown["clients"][number]["functions"];
}) => {
  const line = limitLine(functions);
  const look = `${QUIET} [overflow-wrap:anywhere]`;
  if (functions === undefined || functions.length <= NAMED_AT_ONCE) {
    return <span className={look}>{line}</span>;
  }
  return (
    <details className={look}>
      <summary>{line}</summary>
      <ul className="mt-1 flex flex-col">
        {functions.map((id) => (
          <li key={id}>
            <code>{id}</code>
          </li>
        ))}
      </ul>
    </details>
  );
};

/** A connect answer, of which only this is read here; an older connect leaves either out. */
interface Setup extends Partial<Pick<Shown, "create" | "endpoint">> {
  readonly clients: unknown;
}

const AgentSetup = ({ shown }: { shown: Setup }) => {
  const { create, endpoint } = shown;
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
      <p className={QUIET}>{addressLine(endpoint)}</p>
      <p className="text-sm">{ACCESS_PERMISSIONS}</p>
      <p className={QUIET}>{ACCESS_SETUP}</p>
      <CreateKey create={create} />
    </div>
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
        {AsyncResult.isSuccess(shown) && <AgentSetup shown={shown.value} />}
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
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium [overflow-wrap:anywhere]">
                      {client.label}
                    </span>
                    <Limit functions={client.functions} />
                    {made !== null && <span className={QUIET}>{made}</span>}
                  </div>
                  <div className="flex shrink-0 flex-col gap-2 @md:flex-row">
                    {client.edit !== undefined && (
                      <a
                        aria-label={`Edit list of ${client.label} (opens in a new tab)`}
                        className={buttonVariants({
                          size: "sm",
                          variant: "outline",
                        })}
                        href={client.edit}
                        rel="noopener noreferrer"
                        target="_blank"
                      >
                        Edit list
                      </a>
                    )}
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
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
};
