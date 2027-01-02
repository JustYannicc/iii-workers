// A proposal is only words and an address. Only its id goes back on either press.
import { Button } from "console-blocks/ui/button";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { useEffect, useRef, useState } from "react";

import { RowLogo } from "./connection-logo.tsx";
import { useSettledPress } from "./double-press.ts";
import type { Proposal } from "./mcp-accounts.ts";
import { serverChanges } from "./mcp-server-state.ts";
import type { ServerProblem } from "./mcp-server-state.ts";
import { agentWords } from "./mcp-server-words.ts";
import type { Reach } from "./needs-you.tsx";
import { changeServer } from "./state.ts";

export const Refusal = ({
  problem,
  show,
}: {
  readonly problem: ServerProblem;
  readonly show: Reach["show"];
}) => (
  <>
    <p className="text-destructive text-sm" role="alert">
      {problem.said}
    </p>
    {problem.service !== undefined && (
      <Button
        onClick={() => {
          if (problem.service !== undefined) {
            show(problem.service);
          }
        }}
        size="sm"
        variant="outline"
      >
        Show service
      </Button>
    )}
  </>
);

const Words = ({ proposal }: { readonly proposal: Proposal }) => {
  const { full, short } = agentWords(proposal);
  const [expanded, setExpanded] = useState(false);
  return (
    <p className="text-muted-foreground wrap-anywhere">
      <bdi>{expanded ? full : short}</bdi>
      {short !== full && (
        <Button
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded);
          }}
          size="sm"
          variant="link"
        >
          {expanded ? "Show less" : "Show more"}
        </Button>
      )}
    </p>
  );
};

export interface Proposals {
  readonly rows: readonly Proposal[];
  readonly canAdd: boolean;
  readonly locked: boolean;
  readonly connect: (id: string, host: string) => void;
  readonly show: Reach["show"];
}

export const McpProposals = ({
  canAdd,
  connect,
  locked,
  onDismiss,
  rows,
  show,
}: Proposals & { readonly onDismiss: () => void }) => {
  const changes = useAtomValue(serverChanges);
  const send = useAtomSet(changeServer);
  const { lineGone, pressed } = useSettledPress();
  const focus = useRef<{
    readonly id: string;
    readonly next: Element | null;
    readonly heading: HTMLElement | null | undefined;
  }>(undefined);
  useEffect(() => {
    const at = focus.current;
    if (at === undefined || rows.some(({ id }) => id === at.id)) {
      return;
    }
    focus.current = undefined;
    lineGone();
    if (document.activeElement === document.body) {
      const next = at.next?.querySelector<HTMLButtonElement>(
        "button:not([disabled])"
      );
      (next?.isConnected === true ? next : at.heading)?.focus();
    }
  }, [lineGone, rows]);
  return rows.map((proposal) => {
    const { address, host, id } = proposal;
    const change = changes.get(id);
    const disabled = locked || change?.busy !== undefined;
    return (
      <li
        className="flex flex-wrap items-start gap-3 text-sm wrap-anywhere"
        key={id}
      >
        <RowLogo service="mcp-client" />
        <div className="flex min-w-0 flex-1 basis-48 flex-col items-start gap-1">
          <h3 className="font-medium">{host}</h3>
          <p>{address}</p>
          <Words proposal={proposal} />
          {change?.problem !== undefined && (
            <Refusal problem={change.problem} show={show} />
          )}
        </div>
        <div className="flex gap-2">
          {canAdd && (
            <Button
              aria-label={`Connect ${host}`}
              disabled={disabled}
              onClick={() => {
                pressed();
                connect(id, host);
              }}
              size="sm"
            >
              {change?.busy === "add" ? "Adding…" : "Connect"}
            </Button>
          )}
          <Button
            aria-label={`Dismiss ${host}`}
            disabled={disabled}
            onClick={(event) => {
              pressed();
              onDismiss();
              const row = event.currentTarget.closest("li");
              focus.current = {
                id,
                next: row?.nextElementSibling ?? null,
                heading: row
                  ?.closest('[data-slot="card"]')
                  ?.querySelector("h2"),
              };
              send({ action: "dismiss", host, proposal: id });
            }}
            size="sm"
            variant="outline"
          >
            Dismiss
          </Button>
        </div>
      </li>
    );
  });
};
