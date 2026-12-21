import type { useConfirm } from "@iii-dev/console-ui";
import { Button } from "console-blocks/ui/button";
import { useAtomSet } from "iii-effect-ui/react";

import { QUIET } from "./look.ts";
import type { McpAccountRow } from "./mcp-accounts.ts";
import { grantMcpAccess, stopMcpAccess } from "./state.ts";

const STATUS = {
  granted: "All agents may use reviewed reads for this sign-in.",
  off: "Agent access is off.",
  previous: "Access was for a previous sign-in. Allow again for this one.",
  unknown: "A grant is saved. This sign-in could not be checked.",
};

export const AgentAccess = ({
  row,
  busy,
  canGrant,
  confirm,
  run,
}: {
  row: McpAccountRow;
  busy: boolean;
  canGrant: boolean;
  confirm: ReturnType<typeof useConfirm>["confirm"];
  run: (step: () => Promise<string>) => Promise<void>;
}) => {
  const grant = useAtomSet(grantMcpAccess, { mode: "promise" });
  const stop = useAtomSet(stopMcpAccess, { mode: "promise" });
  const { access, label } = row;
  if (!access) {
    return null;
  }
  const { generation, revision, state } = access;
  const status =
    state === "unknown" && row.state === "sign_in_again"
      ? "A grant is saved. Sign in again to check agent access."
      : STATUS[state];
  const allow = async () => {
    if (
      generation === undefined ||
      !(await confirm({
        title: `Allow all agents to read Cloudflare through ${label}?`,
        description:
          "Agents can read data through the tools approved by the operator, without asking each time. Access ends when you stop it or change sign-ins.",
        confirmLabel: "Allow agent reads",
      }))
    ) {
      return;
    }
    await run(async () => {
      await grant({ service: "cloudflare", label, generation, revision });
      return `Allowed agent reads for ${label}.`;
    });
  };
  const revoke = () => {
    void run(async () => {
      await stop({ service: "cloudflare", label });
      return `Stopped agent access for ${label}.`;
    });
  };
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <span className={QUIET}>{status}</span>
      {canGrant &&
        generation !== undefined &&
        (state === "off" || state === "previous") && (
          <Button
            aria-label={`Allow agent reads for ${label}`}
            disabled={busy}
            onClick={() => {
              void allow();
            }}
            size="sm"
            variant="outline"
          >
            Allow agent reads
          </Button>
        )}
      {state !== "off" && (
        <Button
          aria-label={`Stop agent access for ${label}`}
          disabled={busy}
          onClick={revoke}
          size="sm"
          variant="outline"
        >
          Stop agent access
        </Button>
      )}
    </div>
  );
};
