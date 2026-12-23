// @vitest-environment happy-dom
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import { constVoid } from "effect/Function";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { accountTitle } from "../../ui/src/look.ts";
import { StepFlow } from "../../ui/src/one-flow/step-flow.tsx";
import { catalogue } from "../../ui/src/service-list.ts";
import { Services } from "../../ui/src/services.tsx";
import { snapshot } from "../../ui/src/state.ts";
import { stepRows } from "../../ui/src/steps-state.ts";
import { answers, chat, keyAccount, service } from "../service-answers.ts";
import { lineOf } from "./flow-dom.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

test("a sign-in in both lists appears once beside ordinary and managed MCP accounts", async () => {
  const shared = {
    account: "main",
    display_name: "Travel phone",
    status: "connected",
  };
  const ordinary = { ...keyAccount("exa"), display_name: "Research" };
  const reply = answers([]);
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::accounts::list": {
        return { accounts: [{ ...shared, service: chat.id }, ordinary] };
      }
      case "connect::steps::list": {
        return { services: [{ ...chat, accounts: [{ ...shared, name: "" }] }] };
      }
      case "connect::services::list": {
        return {
          services: [
            service("exa", "Exa", "key"),
            service("cloudflare", "Cloudflare", "mcp_client"),
          ],
        };
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const registry = client.registry();
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    registry.dispose();
  });
  const data = await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot)
  );
  const steps = await Effect.runPromise(
    AtomRegistry.getResult(registry, stepRows)
  );
  assert.deepEqual(data.accounts, [ordinary]);
  const { rows } = catalogue(data, steps.services, [], undefined, undefined, [
    {
      service: "cloudflare",
      guard: "ready",
      guard_glob: "mcp::cloudflare-*::*",
      mcp_client: "ready",
      accounts: [
        {
          by: "connect",
          label: "office",
          server: "cloudflare-office",
          state: "connected",
        },
      ],
    },
  ]);
  assert.deepEqual(
    rows.flatMap((row) => row.suites.map((suite) => suite.id)),
    ["exa"]
  );
  act(() => {
    root.render(
      createElement(ConsolePage, {
        host: client,
        children: createElement(Services, {
          rows,
          onStart: constVoid,
          render: (suite) =>
            suite.accounts.map((row) =>
              createElement(
                "span",
                { key: row.account },
                accountTitle(row).title
              )
            ),
          renderMcp: (entry) =>
            createElement(
              "span",
              { key: entry.id },
              entry.row?.accounts.map((account) => account.label)
            ),
          renderStep: (row, secondary) =>
            createElement(StepFlow, {
              heading: secondary ? `${row.name} on this machine` : undefined,
              key: row.id,
              logo: null,
              now: 0,
              panels: undefined,
              row,
            }),
        }),
      })
    );
  });
  assert.match(container.textContent, /Research/u);
  assert.equal(container.textContent.match(/office/gu)?.length, 1);
  assert.equal(container.textContent.match(/Travel phone/gu)?.length, 1);
  const phone = lineOf(container, "Travel phone");
  assert.match(phone.textContent, /Travel phoneConnected/u);
  assert.doesNotMatch(phone.textContent, /Turn on|Sign in/u);
});
