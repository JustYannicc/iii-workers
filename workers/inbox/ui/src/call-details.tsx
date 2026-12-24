import type { Host } from "@iii-dev/console-ui";
import { Button } from "console-blocks/ui/button";
import { ArrowUpRight } from "lucide-react";

import type { Item } from "../../src/contracts.ts";

type ConsoleHost = Pick<Host, "chat">;

const ChatAction = ({
  host,
  sessionId,
}: {
  readonly host: ConsoleHost;
  readonly sessionId: string | undefined;
}) => {
  if (sessionId === undefined) {
    return (
      <p className="text-muted-foreground mt-3 text-sm">
        The original conversation is unavailable.
      </p>
    );
  }
  const canOpen =
    host.chat?.openConversation !== undefined ||
    host.chat?.selectConversation !== undefined;
  if (!canOpen) {
    return (
      <p className="text-muted-foreground mt-3 text-sm">
        Select the original conversation in the console to see its context.
      </p>
    );
  }
  return (
    <Button
      className="mt-4 w-fit"
      onClick={() => {
        if (host.chat?.openConversation === undefined) {
          host.chat?.selectConversation?.(sessionId);
        } else {
          host.chat.openConversation(sessionId);
        }
      }}
      size="sm"
      type="button"
      variant="outline"
    >
      Open in chat
      <ArrowUpRight aria-hidden data-icon="inline-end" />
    </Button>
  );
};

export const CallDetails = ({
  host,
  item,
}: {
  readonly host: ConsoleHost;
  readonly item: Item;
}) => (
  <div className="bg-muted/30 mt-4 rounded-lg border p-3 @md:p-4">
    {item.functionId !== undefined && item.functionId.length > 0 ? (
      <p className="font-mono text-xs font-medium break-all">
        {item.functionId}
      </p>
    ) : null}
    {item.reason !== undefined && item.reason.length > 0 ? (
      <p className="text-muted-foreground mt-2 text-sm">{item.reason}</p>
    ) : null}
    {item.kind === "approval" ? (
      <>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt>Session</dt>
          <dd className="font-mono break-all">
            <bdi>{item.sessionId}</bdi>
          </dd>
          <dt>Call ID</dt>
          <dd className="font-mono break-all">
            <bdi>{item.functionCallId}</bdi>
          </dd>
          <dt>Namespace</dt>
          <dd className="font-mono break-all">
            <bdi>{item.namespace ?? "Implicit"}</bdi>
          </dd>
        </dl>
        <p className="mt-3 text-sm text-pretty">
          Use your command-line approval helper to match the session and call
          ID. Check the full request there before deciding.
          {item.outsideChat === true ? "" : " Open chat for context."}
        </p>
      </>
    ) : (
      <p className="mt-3 text-sm text-pretty">
        {item.outsideChat === true
          ? "This page cannot answer it. Look again in a moment for its details."
          : "Use the request’s own controls in its conversation. This page cannot answer it."}
      </p>
    )}
    {item.outsideChat === true ? null : (
      <ChatAction host={host} sessionId={item.sessionId} />
    )}
  </div>
);
