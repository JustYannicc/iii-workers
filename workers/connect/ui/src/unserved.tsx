import type { useConfirm } from "@iii-dev/console-ui";
import { Button } from "console-blocks/ui/button";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom } from "iii-effect-ui/react";
import { createContext, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { ConnectionLogo } from "./connection-logo.tsx";
import { causeWords } from "./failure-words.ts";
import { QUIET } from "./look.ts";
import { removeDescription } from "./state.ts";
import type { Unserved } from "./suites.ts";

/** Its id tells it from a service of the same name that is there. */
const listed = (row: Unserved) => `${row.name} (${row.id})`;

const Removal = createContext<{
  ask: (row: Unserved) => Promise<void>;
  locked: boolean;
  waiting: boolean;
} | null>(null);

export const UnservedRow = ({ row }: { row: Unserved }) => {
  const removal = useContext(Removal);
  if (removal === null) {
    throw new Error("Inactive listings need confirmation controls.");
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
      <span className="flex items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
          <ConnectionLogo
            decorative
            name={row.name}
            service={row.id}
            size={24}
          />
        </span>
        <span className={QUIET}>
          {listed(row)} isn&apos;t available right now.
        </span>
      </span>
      <Button
        aria-label={`Remove ${listed(row)} from the list`}
        disabled={removal.locked || removal.waiting}
        onClick={() => {
          void removal.ask(row);
        }}
        size="sm"
        variant="outline"
      >
        Remove
      </Button>
    </div>
  );
};

/** Keep the result visible after the list drops the last description. */
export const DescriptionRemoval = ({
  children,
  confirm,
  locked = false,
}: {
  children: ReactNode;
  /** Whether the lists are not this visit's yet. */
  locked?: boolean;
  confirm: ReturnType<typeof useConfirm>["confirm"];
}) => {
  const [result, remove] = useAtom(removeDescription);
  const [name, setName] = useState<string>();
  const removal = useMemo(
    () => ({
      locked,
      waiting: result.waiting,
      ask: async (row: Unserved) => {
        const sure = await confirm({
          confirmLabel: "Remove",
          description:
            "Its accounts stay. Any credentials it handed to other parts of iii are taken back, and you allow that again if it returns.",
          title: `Remove ${listed(row)} from the list?`,
          tone: "danger",
        });
        if (sure) {
          setName(listed(row));
          remove({ service: row.id });
        }
      },
    }),
    [locked, result.waiting, confirm, remove]
  );
  return (
    <>
      <Removal value={removal}>{children}</Removal>
      {name !== undefined &&
        !result.waiting &&
        AsyncResult.isSuccess(result) && (
          <output className={QUIET}>Removed {name} from the list.</output>
        )}
      {name !== undefined &&
        !result.waiting &&
        AsyncResult.isFailure(result) && (
          <p className={QUIET} role="alert">
            {causeWords(result.cause, name)}
          </p>
        )}
    </>
  );
};
