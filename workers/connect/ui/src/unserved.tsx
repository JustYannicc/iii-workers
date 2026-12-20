import type { useConfirm } from "@iii-dev/console-ui";
import { Button } from "console-blocks/ui/button";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom } from "iii-effect-ui/react";
import { useState } from "react";

import { causeWords } from "./failure-words.ts";
import { QUIET } from "./look.ts";
import { removeDescription } from "./state.ts";
import type { Unserved } from "./suites.ts";

/** Keep the result visible after the list drops the last description. */
export const UnservedList = ({
  rows,
  confirm,
}: {
  rows: readonly Unserved[];
  confirm: ReturnType<typeof useConfirm>["confirm"];
}) => {
  const [result, remove] = useAtom(removeDescription);
  const [name, setName] = useState<string>();
  const ask = async (row: Unserved) => {
    const sure = await confirm({
      confirmLabel: "Remove",
      description:
        "Accounts stay. Any credentials this service delivered are taken back.",
      title: `Remove ${row.name}?`,
      tone: "danger",
    });
    if (sure) {
      setName(row.name);
      remove({ service: row.id });
    }
  };
  return (
    <>
      {rows.length > 0 && (
        <ul className="flex flex-col divide-y border-t">
          {rows.map((row) => (
            <li
              className="flex flex-wrap items-center justify-between gap-3 py-3"
              key={row.id}
            >
              <span className={QUIET}>
                {row.name}: nothing on this server offers it any more
              </span>
              <Button
                aria-label={`Remove ${row.name}`}
                disabled={result.waiting}
                onClick={() => {
                  void ask(row);
                }}
                size="sm"
                variant="outline"
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {name !== undefined &&
        !result.waiting &&
        AsyncResult.isSuccess(result) && (
          <output className={QUIET}>Removed {name}.</output>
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
