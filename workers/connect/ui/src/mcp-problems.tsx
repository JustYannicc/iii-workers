// Why an action on a server set up on the console's MCP page did not go through, kept by the page
// and not by the row.
import { Button } from "console-blocks/ui/button";
import { useState } from "react";

import type { ServiceRow } from "./service-list.ts";

// Refresh can move a failed action out of the selected tab before the call settles.
// Keep its explanation on the page until the next attempt or dismissal.
export const useMcpProblems = () => {
  const [messages, setMessages] = useState<ReadonlyMap<string, string>>(
    new Map()
  );
  const report = (server: string, message?: string) => {
    setMessages((before) => {
      const next = new Map(before);
      if (message === undefined) {
        next.delete(server);
      } else {
        next.set(server, message);
      }
      return next;
    });
  };
  const renderError = (server: string) => {
    const message = messages.get(server);
    return message === undefined ? null : (
      <div className="flex flex-wrap items-center gap-2" key={server}>
        <p className="text-destructive text-sm" role="alert">
          {server} · {message}
        </p>
        <Button
          aria-label={`Dismiss error for ${server}`}
          onClick={() => {
            report(server);
          }}
          size="sm"
          variant="outline"
        >
          Dismiss
        </Button>
      </div>
    );
  };
  const renderMissing = (visible: readonly ServiceRow[]) =>
    [...messages.keys()].map((server) =>
      visible.some(({ mcp }) =>
        mcp.some(({ manual }) => manual?.server === server)
      )
        ? null
        : renderError(server)
    );
  return { messages, report, renderError, renderMissing };
};
