// The row of a service whose own worker signs it in, drawn over an in-memory console: what connect
// answers for each step is given in order, and every call the row makes is kept.
import type { PanelOpenRequest } from "@iii-dev/console-ui";
import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

import type { StepShown } from "../../src/contracts.ts";
import { useAnnouncement } from "../../ui/src/announcement.ts";
import { StepFlow } from "../../ui/src/one-flow/step-flow.tsx";
import { useStepRows } from "../../ui/src/step-rows.ts";
import type { StepRow } from "../../ui/src/steps.ts";
import { buttonIn, choose, dialog, findOwn, fix, pressIn } from "./flow-dom.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export const NOW = Date.UTC(2026, 11, 23, 12);

/** The row as the page gives it: from the list, once that was read. */
const Listed = ({
  onSaid,
  panels,
  row,
}: {
  /** What the page's live region would hold now. */
  readonly onSaid: (text: string | undefined) => void;
  readonly panels: { readonly open: (request: PanelOpenRequest) => void };
  readonly row: StepRow;
}) => {
  const { rows } = useStepRows();
  const text = useAnnouncement()?.text;
  useEffect(() => {
    onSaid(text);
  }, [onSaid, text]);
  return createElement(StepFlow, {
    logo: null,
    now: NOW,
    panels,
    row: rows.find(({ id }) => id === row.id) ?? row,
  });
};

export const drawStep = async (
  row: StepRow,
  {
    checks = () => ({ checked: true }),
    forgets = { removed: true },
    steps = [],
  }: {
    /** What the account's worker says when it is asked for a check. */
    readonly checks?: () => { readonly checked: boolean };
    readonly forgets?: { readonly removed: boolean; readonly why?: string };
    /** What each ask for a step answers; the one after the last stays on its way. */
    readonly steps?: readonly StepShown[];
  } = {}
) => {
  const queue = [...steps];
  let listed = row;
  const client = fakeConsole(async (id) => {
    switch (id) {
      case "connect::steps::list": {
        return { services: [listed] };
      }
      case "connect::steps::step": {
        return queue.shift() ?? (await Promise.withResolvers<never>().promise);
      }
      case "connect::steps::check": {
        return checks();
      }
      case "connect::steps::forget": {
        return forgets;
      }
      case "connect::steps::rename": {
        return { renamed: true };
      }
      case "connect::steps::cancel": {
        return { cancelled: true };
      }
      default: {
        throw new Error(`not connect's: ${id}`);
      }
    }
  });
  let said: string | undefined;
  const onSaid = (text: string | undefined) => {
    said = text;
  };
  const opened: PanelOpenRequest[] = [];
  const panels = {
    open: (request: PanelOpenRequest) => {
      opened.push(request);
    },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  await act(async () => {
    root.render(
      createElement(ConsolePage, {
        children: createElement(Listed, { onSaid, panels, row }),
        host: client,
      })
    );
    await Promise.resolve();
  });
  const add = `Add account for ${row.name}`;
  return {
    /** Adds an account, through the row's one button. */
    add: async () => {
      await pressIn(container, add);
    },
    /** Whether an account can be added now. */
    adds: () => !buttonIn(container, add).disabled,
    /** What the row asked of connect, but for its list. */
    asked: () =>
      client.calls
        .filter(({ functionId }) => functionId !== "connect::steps::list")
        .map(({ functionId, payload }) => [functionId, payload]),
    choose: async (account: string, entry: string) => {
      await choose(container, account, entry);
    },
    container,
    /** An account's one button, if it has one. */
    fixOf: (account: string, does: string) =>
      findOwn(container, `${does}:`, account),
    fix: async (account: string, does: string) => {
      await fix(container, account, does);
    },
    lists: () =>
      client.calls.filter(
        ({ functionId }) => functionId === "connect::steps::list"
      ).length,
    opened,
    pressDialog: async (name: string) => {
      await pressIn(dialog(), name);
    },
    /** What the list says from its next read on. */
    listNext: (next: StepRow) => {
      listed = next;
    },
    saidNow: () => said,
    text: () => container.textContent,
  };
};
