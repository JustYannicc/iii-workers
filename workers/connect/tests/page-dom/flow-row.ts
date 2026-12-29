// One service's row with its dialogs, drawn over a page that records what it was asked for: what
// the person gives, which sign-ins start and where, and which accounts a consent was asked for.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import type { Give } from "../../ui/src/actions.ts";
import type { Manage } from "../../ui/src/manage.ts";
import { SuiteFlow } from "../../ui/src/one-flow/suite-flow.tsx";
import type { SuiteFlowProps } from "../../ui/src/one-flow/suite-flow.tsx";
import { PaneContext } from "../../ui/src/pane-visible.ts";
import type { Pane } from "../../ui/src/pane-visible.ts";
import { suitesOf } from "../../ui/src/suites.ts";
import type {
  Action,
  AppInput,
  KeyInput,
  SuiteRow,
} from "../../ui/src/suites.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const suites = suitesOf(sample.services, sample.accounts, sample.clients);

export const suite = (id: string): SuiteRow => {
  const found = suites.find((each) => each.id === id);
  assert.ok(found, `the sample has ${id}`);
  return found;
};

export const settled = async () => {
  await Promise.resolve();
};

/** What the row draws beside its suite, unless a test says otherwise. */
export const PAGE: SuiteFlowProps["page"] = {
  blockedAction: null,
  clickedHere: undefined,
  fallen: false,
  openTab: () => assert.fail("no tab is asked for"),
  retry: undefined,
};

const SHOWN: Pane = { canTell: true, shown: () => true };

export const drawFlow = (
  row: SuiteRow,
  pane: Pane = SHOWN,
  /** What connect answers when it is asked for a consent. */
  answer: () => Promise<string | undefined> = async () =>
    await Promise.resolve("consent-1")
) => {
  const apps: AppInput[] = [];
  const consents: (readonly [string | undefined, string])[] = [];
  const keys: KeyInput[] = [];
  const removed: string[] = [];
  const starts: Action[] = [];
  const ways: (string | undefined)[] = [];
  const give: Give = {
    consent: async (_suite, account, service) => {
      consents.push([account, service]);
      return await answer();
    },
    giveInput: () => assert.fail("no input is given"),
    // As the page's: a consent is asked for first, and none sends nothing.
    linkKey: async (_suite, { consent, ...key }) => {
      if (consent === undefined) {
        keys.push(key);
        return;
      }
      const replace = await consent();
      if (replace !== undefined) {
        keys.push({ ...key, replace });
      }
      await settled();
    },
    pending: () => false,
    putAwayInputs: () => assert.fail("nothing is put away"),
    removeApp: () => assert.fail("no app is removed"),
    saveApp: async (_suite, app) => {
      apps.push(app);
      await settled();
    },
    saveAppAndSignIn: async (_suite, app) => {
      apps.push(app);
      await settled();
    },
  };
  const manage: Manage = {
    cancelSignIn: () => assert.fail("no sign-in is cancelled"),
    checkAgain: () => assert.fail("nothing is checked again"),
    deleteInput: () => assert.fail("no input is deleted"),
    discard: settled,
    finishSignIn: settled,
    leaveOut: () => assert.fail("nothing is left out"),
    makeDefault: () => assert.fail("no default is set"),
    remove: (_suite, { account }) => {
      removed.push(account);
    },
    rename: () => assert.fail("nothing is renamed"),
    unname: () => assert.fail("no name is taken off"),
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (more: Partial<SuiteFlowProps> = {}) => {
    act(() => {
      root.render(
        createElement(
          PaneContext,
          { value: pane },
          createElement(SuiteFlow, {
            give,
            logo: null,
            manage,
            now: Date.UTC(2026, 0, 1),
            onContinue: undefined,
            onStart: (_suite, action, way) => {
              starts.push(action);
              ways.push(way);
            },
            onStopWaiting: () => {
              // Nothing to stop here.
            },
            opening: false,
            page: PAGE,
            problem: null,
            suite: row,
            wait: undefined,
            ...more,
          })
        )
      );
    });
  };
  render();
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return {
    apps,
    consents,
    container,
    give,
    keys,
    removed,
    render,
    starts,
    ways,
  };
};
