import type { useConfirm } from "@iii-dev/console-ui";
import { Button } from "console-blocks/ui/button";
import { useAtomSet } from "iii-effect-ui/react";

import { QUIET } from "./look.ts";
import type { McpAccountRow } from "./mcp-accounts.ts";
import { grantMcpAccess, stopMcpAccess } from "./state.ts";

const STATUS = {
  granted: "All agents can read through this account.",
  off: "Agents can't use this account.",
  previous:
    "Agents could read through your last sign-in. Allow it again for this one.",
  unknown: "Agents were allowed to read here. Can't check that right now.",
};

export const AgentAccess = ({
  row,
  title,
  busy,
  canGrant,
  confirm,
  run,
}: {
  row: McpAccountRow;
  /** What the account is called on its row. */
  title: string;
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
      ? "Agents were allowed to read here. Sign in again to check that."
      : STATUS[state];
  const allow = async () => {
    if (
      generation === undefined ||
      !(await confirm({
        title:
          title === "Cloudflare"
            ? "Allow all agents to read Cloudflare?"
            : `Allow all agents to read Cloudflare through ${title}?`,
        description:
          "Agents can read data through the approved tools without asking each time. Access ends when you stop it or change sign-ins.",
        confirmLabel: "Allow agent reads",
      }))
    ) {
      return;
    }
    await run(async () => {
      await grant({ service: "cloudflare", label, generation, revision });
      return `Allowed agent reads for ${title}.`;
    });
  };
  const revoke = () => {
    void run(async () => {
      await stop({ service: "cloudflare", label });
      return `Stopped agent access for ${title}.`;
    });
  };
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <span className={QUIET}>{status}</span>
      {canGrant &&
        generation !== undefined &&
        (state === "off" || state === "previous") && (
          <Button
            aria-label={`Allow agent reads for ${title}`}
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
          aria-label={`Stop agent access for ${title}`}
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
