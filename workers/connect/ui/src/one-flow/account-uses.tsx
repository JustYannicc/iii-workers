// "What it may do" of an account that signs in for one thing: that thing, and, for an account of an
// MCP service, what agents can do with it, which the person changes in their settings for agents.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { constVoid } from "effect/Function";
import type { ReactNode } from "react";

import type { McpAgents } from "../../../src/contracts.ts";
import { MENU_WORDS } from "./flow.ts";
import type { Service } from "./service.ts";
import { UsesList } from "./uses-list.tsx";

const NOTHING: readonly string[] = [];

/** What agents can do; `unknown` when nobody who knows answered. */
type AgentsShown = McpAgents | "unknown";

const AGENTS: Readonly<Record<AgentsShown, string>> = {
  depends: "What agents can do here depends on your settings for agents.",
  nothing: "Agents can't use this account.",
  opened:
    "Agents can read what your settings open here. They ask before they change anything.",
  unknown: "Can't check that right now.",
};

/** agent-guard's field "Always block", in the console's settings. */
const ALWAYS_BLOCK = "#/configuration/workers/agent-guard/deny";

export const AccountUses = ({
  agents,
  logo,
  name,
  onClose,
  service,
}: {
  /** None for an account agents have no tools of. */
  readonly agents?: AgentsShown;
  readonly logo: ReactNode;
  readonly name: string;
  readonly onClose: () => void;
  readonly service: Service;
}) => {
  // Signed in for all of it: nothing here can be taken out.
  const uses = [{ fixed: "on" as const, id: service.id, name: service.name }];
  return (
    <Dialog
      description={name}
      footer={<Button onClick={onClose}>Done</Button>}
      logo={logo}
      onClose={onClose}
      open
      title={MENU_WORDS.uses}
    >
      <UsesList leftOut={NOTHING} onChange={constVoid} uses={uses} />
      {agents !== undefined && (
        <div className="flex flex-col items-start gap-2 border-t pt-4">
          <p className="text-pretty">{AGENTS[agents]}</p>
          {(agents === "opened" || agents === "depends") && (
            <a className="underline" href={ALWAYS_BLOCK} onClick={onClose}>
              Block a tool
            </a>
          )}
        </div>
      )}
    </Dialog>
  );
};
