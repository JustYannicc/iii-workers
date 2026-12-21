import assert from "node:assert/strict";

import {
  closedWeeks,
  reportClients,
  unavailableWeek,
} from "@iii-workers/pools-tools/report";
import { Effect, Option, Schema, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { createElement } from "react";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { onTestFinished, test, vi } from "vitest";

import { teamTools, TeamNotConfigured } from "../src/contracts.ts";
import type { Panel } from "../ui/src/team/fresh-read.ts";
import { tools } from "../ui/src/team/panels-state.ts";

type Read = Panel<typeof teamTools.output.Type>;
const { ToolsSummary } = await vi.importActual<{
  ToolsSummary: ComponentType<{ panel: Read; onRetry: () => void }>;
}>("../ui/src/team/tools-panel.tsx");
const draw = (panel: Read) =>
  renderToStaticMarkup(
    createElement(ToolsSummary, { panel, onRetry: () => assert.fail() })
  );
const empty = {
  clients: reportClients,
  weeks: closedWeeks(Date.UTC(2026, 2, 31)).map(unavailableWeek),
};
const report = {
  clients: reportClients,
  weeks: empty.weeks.map((row) =>
    row.week === "2026-03-23"
      ? {
          ...row,
          count: 1234,
          recognized: 0,
          actions: [
            {
              connector: "unknown",
              action: "unknown",
              count: 1234,
              failures: null,
            },
          ],
        }
      : row
  ),
};

test("only the released figures and labels appear, including a genuine recognized zero", () => {
  const html = draw({ kind: "shown", value: report });
  for (const label of [
    ...reportClients,
    "Monday",
    "Tuesday at 00:00 UTC",
    "Week of 2026-03-23 (UTC)",
    "Calls 1,234",
    "Recognized calls 0",
    "Reported failures Not released",
    "unknown / unknown",
  ]) {
    assert.ok(html.includes(label), label);
  }
  assert.equal(html.match(/No counts released/gu)?.length, 3);
  assert.doesNotMatch(html, /Reported failures 0/u);
  const absent = draw({ kind: "shown", value: empty });
  assert.match(absent, /No weekly tool counts released for these weeks/u);
  assert.doesNotMatch(absent, /Calls 0|<table/u);
});

test("the page reads only the gateway and clears stale counts on failure or loss of configuration", async () => {
  let reply = async () => await Promise.resolve(report);
  const client = fakeConsole(async () => await reply());
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(tools.panel);
  const settled = async () =>
    Option.getOrThrow(
      await Effect.runPromise(
        AtomRegistry.toStream(registry, tools.panel).pipe(
          Stream.filter((panel) => panel.kind !== "reading"),
          Stream.runHead
        )
      )
    );
  assert.deepEqual(await settled(), { kind: "shown", value: report });
  assert.deepEqual(client.calls, [{ functionId: teamTools.id, payload: {} }]);
  reply = () => {
    throw new Error("planted-source-message");
  };
  registry.set(tools.retry, undefined);
  assert.equal(draw(registry.get(tools.panel)), "");
  const failed = draw(await settled());
  assert.match(failed, /Weekly tool usage unavailable\./u);
  assert.match(failed, /Try again/u);
  assert.doesNotMatch(failed, /1,234|planted-source-message/u);
  const encode = Schema.encodeSync(
    Schema.toCodecJson(teamTools.error ?? Schema.Never)
  );
  reply = () => {
    throw typedFailure(teamTools.id, encode(new TeamNotConfigured()));
  };
  registry.set(tools.retry, undefined);
  assert.equal(draw(await settled()), "");
});
