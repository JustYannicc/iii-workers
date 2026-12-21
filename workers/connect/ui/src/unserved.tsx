import type { useConfirm } from "@iii-dev/console-ui";
import { Button } from "console-blocks/ui/button";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom } from "iii-effect-ui/react";
import { createContext, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { causeWords } from "./failure-words.ts";
import { QUIET } from "./look.ts";
import { removeDescription } from "./state.ts";
import type { Unserved } from "./suites.ts";

const descriptionName = (row: Unserved) => `${row.name} (${row.id})`;

const Removal = createContext<{
  ask: (row: Unserved) => Promise<void>;
  waiting: boolean;
} | null>(null);

export const UnservedRow = ({ row }: { row: Unserved }) => {
  const removal = useContext(Removal);
  if (removal === null) {
    throw new Error("Stored descriptions need confirmation controls.");
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
      <span className={QUIET}>
        Stored description for {descriptionName(row)}. No running app offers
        this sign-in.
      </span>
      <Button
        aria-label={`Remove stored description for ${descriptionName(row)}`}
        disabled={removal.waiting}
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
}: {
  children: ReactNode;
  confirm: ReturnType<typeof useConfirm>["confirm"];
}) => {
  const [result, remove] = useAtom(removeDescription);
  const [name, setName] = useState<string>();
  const removal = useMemo(
    () => ({
      waiting: result.waiting,
      ask: async (row: Unserved) => {
        const sure = await confirm({
          confirmLabel: "Remove",
          description:
            "Accounts stay. Any credentials this service delivered are taken back.",
          title: `Remove the stored description for ${descriptionName(row)}?`,
          tone: "danger",
        });
        if (sure) {
          setName(descriptionName(row));
          remove({ service: row.id });
        }
      },
    }),
    [result.waiting, confirm, remove]
  );
  return (
    <>
      <Removal value={removal}>{children}</Removal>
      {name !== undefined &&
        !result.waiting &&
        AsyncResult.isSuccess(result) && (
          <output className={QUIET}>
            Removed the stored description for {name}.
          </output>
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
