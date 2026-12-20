// The rows of services whose own worker signs them in, wired to their atoms (steps-state.ts): the
// list as connect reads it, each row's sign-in on this page, and its clicks. A tab of iii's browser
// a step names opens in the Browser panel beside the page, never anywhere else.
import { useConfirm } from "@iii-dev/console-ui";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { useCallback, useMemo } from "react";

import { BROWSER_PAGE } from "./sign-in-tab.ts";
import type { Panels } from "./sign-in-tab.ts";
import { StepServiceRow } from "./step-row.tsx";
import {
  answersOnce,
  cancelOf,
  driveOf,
  forgetProblems,
  forgetStepAccount,
  phases,
  renameProblems,
  renameStepAccount,
  rowsSettle,
  stepRows,
} from "./steps-state.ts";
import type { Drive } from "./steps-state.ts";
import { accountCalled, IDLE } from "./steps.ts";
import type { StepActions, StepRow } from "./steps.ts";

/** The rows as last read, and why the last read failed. */
export const useStepRows = (): {
  readonly rows: readonly StepRow[];
  readonly error: string | null;
} => {
  const result = useAtomValue(stepRows);
  useAtomValue(rowsSettle);
  const rows = Option.getOrUndefined(AsyncResult.value(result))?.services;
  const error = AsyncResult.isFailure(result)
    ? "Couldn't read the services that sign in on this machine."
    : null;
  return useMemo(() => ({ error, rows: rows ?? [] }), [error, rows]);
};

/** What a start click asks: an account again, and taking over another page's sign-in. */
type Start = Extract<Drive, { kind: "start" }>;
/** A start, filled one field at a time. */
type StartGiven = { -readonly [K in keyof Start]: Start[K] };

const startOf = (account?: string, replace?: boolean): Drive => {
  const start: StartGiven = { kind: "start" };
  if (account !== undefined) {
    start.account = account;
  }
  if (replace === true) {
    start.replace = true;
  }
  return start;
};

/** What was said of a row's accounts, by account, from what is kept by `service/account`. */
const ofRow = (
  problems: Readonly<Record<string, string>>,
  service: string
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(problems).flatMap(([key, why]) =>
      key.startsWith(`${service}/`)
        ? [[key.slice(service.length + 1), why]]
        : []
    )
  );

/** One row, with its own sign-in's atoms. */
export const StepRowView = ({
  secondary,
  row,
  panels,
}: {
  row: StepRow;
  panels: Panels | undefined;
  secondary: boolean;
}) => {
  const phase = useAtomValue(phases)[row.id] ?? IDLE;
  const problems = useAtomValue(forgetProblems);
  const drive = useAtomSet(driveOf(row.id));
  const cancel = useAtomSet(cancelOf(row.id));
  const forget = useAtomSet(forgetStepAccount);
  const rename = useAtomSet(renameStepAccount);
  const renaming = useAtomValue(renameProblems);
  const { confirm, dialog } = useConfirm();
  const openTab = useCallback(
    (tab: string) => {
      panels?.open({ context: { sessionId: tab }, pageId: BROWSER_PAGE });
    },
    [panels]
  );
  const actions = useMemo<StepActions>(
    () => ({
      answer: (values) => {
        drive({ answers: answersOnce(values), kind: "answer" });
      },
      cancel: () => {
        cancel(null);
      },
      forget: (account, again) => {
        if (again === true) {
          forget({ account, service: row.id });
          return;
        }
        const found = row.accounts.find((each) => each.account === account);
        const who =
          found === undefined ? "this account" : accountCalled(found, row.name);
        const asking = async () => {
          const sure = await confirm({
            confirmLabel: "Remove",
            description: `${row.name} signs ${who} out on this machine, and iii stops using it.`,
            title: `Remove ${who}?`,
            tone: "danger",
          });
          if (sure) {
            forget({ account, service: row.id });
          }
        };
        void asking();
      },
      instead: (input) => {
        drive({ input, kind: "instead" });
      },
      openTab,
      rename: (account, title) => {
        rename({ account, service: row.id, title });
      },
      retry: () => {
        drive({ kind: "retry" });
      },
      start: (account, replace) => {
        drive(startOf(account, replace));
      },
    }),
    [
      cancel,
      confirm,
      drive,
      forget,
      openTab,
      rename,
      row.accounts,
      row.id,
      row.name,
    ]
  );
  const mine = useMemo(() => ofRow(problems, row.id), [problems, row.id]);
  const mineRenaming = useMemo(
    () => ofRow(renaming, row.id),
    [renaming, row.id]
  );
  return (
    <>
      {dialog}
      <StepServiceRow
        secondary={secondary}
        actions={actions}
        phase={phase}
        problems={mine}
        renameProblems={mineRenaming}
        row={row}
      />
    </>
  );
};
