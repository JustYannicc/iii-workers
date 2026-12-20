import { Button } from "console-blocks/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "console-blocks/ui/select";
import { useState } from "react";

import type { Start } from "./actions.ts";
import { QUIET } from "./look.ts";
import type { Action, SuiteRow } from "./suites.ts";

export const useWebChoices = (suite: SuiteRow) => {
  const [selected, setSelected] = useState<string>();
  const answer = suite.webOptions;
  const explicit = answer?.homes ?? [];
  const homes =
    answer?.default_home === undefined
      ? explicit
      : [answer.default_home, ...explicit];
  const origin =
    selected !== undefined && homes.length > 1 && explicit.includes(selected)
      ? selected
      : undefined;
  return {
    homes,
    origin,
    select: setSelected,
    apps: answer?.apps,
    paired:
      answer?.apps !== undefined ||
      (suite.takes === "web" && suite.alternative === true),
    choose: (action: Action): Action =>
      origin === undefined ? action : { ...action, origin },
  };
};

export const WebChoices = ({
  choices,
  suite,
  start,
  waiting,
}: {
  choices: ReturnType<typeof useWebChoices>;
  suite: SuiteRow;
  start: Start;
  waiting: boolean;
}) => {
  const { apps, homes, origin, select } = choices;
  if (
    suite.takes !== "web" ||
    suite.cannotStart !== undefined ||
    (homes.length < 2 && apps === undefined)
  ) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2 pb-3">
      {homes.length > 1 && (
        <Select
          value={origin ?? homes[0]}
          onValueChange={(value: string | null) => {
            select(value ?? undefined);
          }}
          disabled={waiting}
        >
          <SelectTrigger aria-label={`Website for ${suite.name}`} size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {homes.map((home) => (
              <SelectItem key={home} value={home}>
                {home}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {apps?.length === 0 && <p className={QUIET}>Sign in to the app first.</p>}
      {apps?.map(({ account, website }) =>
        website === undefined ? (
          <Button
            key={account}
            size="sm"
            disabled={waiting}
            onClick={() => {
              start(suite, { ...suite.connect, appAccount: account });
            }}
          >
            Sign in to the website for {account}
          </Button>
        ) : (
          <p className={QUIET} key={account}>
            App account {account} uses website account {website}.
          </p>
        )
      )}
    </div>
  );
};
