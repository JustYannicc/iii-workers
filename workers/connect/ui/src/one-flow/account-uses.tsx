// "What it may do" of an account that signs in for one thing: that thing, and, where the row carries
// such a grant, whether all agents may read through it. The question names the sign-in it was asked
// about (its generation and revision), and a yes is bound to exactly that one.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { constVoid } from "effect/Function";
import { useState } from "react";
import type { ReactNode } from "react";

import type { McpAccountRow } from "../mcp-accounts.ts";
import { Said } from "./app-form.tsx";
import { MENU_WORDS } from "./flow.ts";
import type { Service } from "./service.ts";
import { UsesList } from "./uses-list.tsx";

type Access = NonNullable<McpAccountRow["access"]>;

/** The sign-in a yes is for. */
export interface Bound {
  readonly generation: NonNullable<Access["generation"]>;
  readonly revision: Access["revision"];
}

const NOTHING: readonly string[] = [];

const STATUS: Readonly<Record<Access["state"], string>> = {
  granted: "All agents can read through this account.",
  // Only what the person allowed here: agent-guard's settings can open tools of the account too.
  off: "You haven't allowed agent reads here, but your settings for agents may still open some tools.",
  previous:
    "You allowed agent reads for your last sign-in. Allow them again for this one.",
  unknown: "Agents were allowed to read here. Can't check that right now.",
};

export interface AgentReads {
  readonly access: Access;
  /** Whether a call is on its way. */
  readonly busy: boolean;
  /** Whether a yes can go through now; a stop always can. */
  readonly canAllow: boolean;
  readonly onAllow: (bound: Bound) => void;
  readonly onStop: () => void;
  /** Why the last answer did not go through. */
  readonly said: string | undefined;
  /** Whether the account has to sign in again before its grant can be checked. */
  readonly signedOut: boolean;
}

export const AccountUses = ({
  agents,
  logo,
  name,
  onClose,
  service,
}: {
  readonly agents?: AgentReads | undefined;
  readonly logo: ReactNode;
  readonly name: string;
  readonly onClose: () => void;
  readonly service: Service;
}) => {
  const [asking, setAsking] = useState<Bound>();
  if (agents !== undefined && asking !== undefined) {
    const cancel = () => {
      setAsking(undefined);
    };
    return (
      <Dialog
        footer={
          <>
            <Button onClick={cancel} variant="ghost">
              Cancel
            </Button>
            <Button
              onClick={() => {
                cancel();
                agents.onAllow(asking);
              }}
            >
              Allow agent reads
            </Button>
          </>
        }
        logo={logo}
        onClose={onClose}
        open
        title={
          name === service.name
            ? `Allow all agents to read ${name}?`
            : `Allow all agents to read ${service.name} through ${name}?`
        }
      >
        <p className="text-pretty">
          Agents can read data through the approved tools without asking each
          time. What you allow here ends when you stop it or change sign-ins.
        </p>
      </Dialog>
    );
  }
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
      {agents !== undefined && <Agents {...agents} onAsk={setAsking} />}
    </Dialog>
  );
};

const Agents = ({
  access: { generation, revision, state },
  busy,
  canAllow,
  onAsk,
  onStop,
  said,
  signedOut,
}: AgentReads & { readonly onAsk: (bound: Bound) => void }) => (
  <div className="flex flex-col items-start gap-2 border-t pt-4">
    <p className="text-pretty">
      {state === "unknown" && signedOut
        ? "Agents were allowed to read here. Sign in again to check that."
        : STATUS[state]}
    </p>
    <div className="flex flex-wrap gap-2 empty:hidden">
      {canAllow &&
        generation !== undefined &&
        (state === "off" || state === "previous") && (
          <Button
            disabled={busy}
            onClick={() => {
              onAsk({ generation, revision });
            }}
            size="sm"
            variant="outline"
          >
            Allow agent reads
          </Button>
        )}
      {state !== "off" && (
        <Button disabled={busy} onClick={onStop} size="sm" variant="outline">
          Stop allowing agent reads
        </Button>
      )}
    </div>
    <Said said={said} />
  </div>
);
