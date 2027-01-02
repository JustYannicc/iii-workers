// Why an action on a server set up on the console's MCP page did not go through, kept by the page
// and not by the row.
import { Button } from "console-blocks/ui/button";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { useState } from "react";

import { serverChanges } from "./mcp-server-state.ts";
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

export const RemovalProblem = ({
  server,
  revision,
}: {
  server: string;
  revision: string;
}) => {
  const key = `remove/${server}`;
  const change = useAtomValue(serverChanges).get(key);
  const set = useAtomSet(serverChanges);
  if (change?.removal?.revision !== revision || change.problem === undefined) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="text-destructive text-sm" role="alert">
        {server} · {change.problem.said}
      </p>
      <Button
        aria-label={`Dismiss error for ${server}`}
        size="sm"
        variant="outline"
        onClick={() => {
          set((before) => {
            if (before.get(key) !== change) {
              return before;
            }
            const next = new Map(before);
            if (change.busy === undefined || change.finished === undefined) {
              next.delete(key);
            } else {
              next.set(key, { busy: change.busy, finished: change.finished });
            }
            return next;
          });
        }}
      >
        Dismiss
      </Button>
    </div>
  );
};

export const MissingRemovals = ({
  visible,
}: {
  visible: readonly ServiceRow[];
}) => {
  const changes = useAtomValue(serverChanges);
  return [...changes.values()].map(({ removal }) => {
    if (removal === undefined) {
      return null;
    }
    const { server, revision } = removal;
    const here = visible.some(({ mcp }) =>
      mcp.some(
        ({ manual }) =>
          manual?.added_here === true &&
          manual.server === server &&
          manual.revision === revision
      )
    );
    return here ? null : (
      <RemovalProblem key={server} server={server} revision={revision} />
    );
  });
};
