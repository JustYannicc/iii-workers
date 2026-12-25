// A person who leaves the Models page and comes back in the same tab, on an engine whose answers a
// test holds back, changes or refuses.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Source } from "iii-effect-ui";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { vi } from "vitest";

import { balanceExplain } from "../../src/balance-contract.ts";
import { accountsList } from "../../src/contracts.ts";
import {
  historyStatus,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../../src/history-contract.ts";
import { resetsList } from "../../src/resets-contract.ts";
import { fixtureConsole } from "../../ui/fixtures/client.ts";
import type { ResetScene } from "../../ui/fixtures/resets.ts";
import { fixtureNow } from "../../ui/fixtures/usage-rows.ts";
import { modelsTab } from "./models.ts";

type Named = Extract<Source, { readonly id: string }>;
type Given = Schema.Json | typeof accountsList.output.Type;
type Answer = () => Given | Promise<Given>;

/** Every read of the personal page but the one that says it is the personal page. */
export const READS: readonly Named[] = [
  accountsList,
  balanceExplain,
  historyStatus,
  resetsList,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
];

/** Not answered while the test runs. */
export const waits: Answer = async () => await Effect.runPromise(Effect.never);
/** A call that failed with one of iii's codes. */
export const code =
  (name: string): Answer =>
  () => {
    throw Object.assign(new Error(`failed with ${name}`), { code: name });
  };

const asPayload = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown)
);

/** The fixtures' history of a window is the same in every test, and slow to make. */
const history = new Map<string, Promise<Schema.Json>>();
const HISTORY: ReadonlySet<string> = new Set([
  usageForecast.id,
  usageOverview.id,
  usageSeries.id,
]);

/** Lets everything under way that no timer holds end. */
export const settle = async (milliseconds = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
};

const click = async (button: HTMLButtonElement) => {
  await act(async () => {
    button.click();
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** What a visit shows. */
const seen = (container: HTMLElement) => {
  const text = () => container.textContent;
  const buttons = (name: string) =>
    [...container.querySelectorAll("button")].filter(
      ({ textContent }) => textContent === name
    );
  return {
    /** Whether the page has its dials, and so an account list it stands by. */
    dials: () => container.querySelector("[data-weekly-gauges] meter") !== null,
    /** Whether each button of this name is locked. */
    locked: (name: string) => buttons(name).map(({ disabled }) => disabled),
    press: async (name: string) => {
      const [button] = buttons(name);
      assert.ok(button, `no button ${name} in ${text()}`);
      await click(button);
    },
    /** Answers the open question with yes. */
    sayYes: async () => {
      const [, yes] = container.querySelectorAll<HTMLButtonElement>(
        '[role="alertdialog"] button'
      );
      assert.ok(yes, `no question in ${text()}`);
      await click(yes);
    },
    row: (name: string) =>
      container.querySelector(`li[aria-label="${name}"]`)?.textContent ?? "",
    text,
    usage: () =>
      container.querySelector("[data-summary-as-of]")?.textContent ?? "",
  };
};

export const engine = (
  resets: ResetScene = "available",
  start = fixtureNow
) => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });
  vi.setSystemTime(start);
  const fixture = fixtureConsole({ resets });
  const instead = new Map<string, Answer>();
  const recorded = async (
    id: string,
    payload: ReturnType<typeof asPayload>
  ) => {
    const ask = async () => await fixture.iii.call<Schema.Json>(id, payload);
    if (!HISTORY.has(id)) {
      return await ask();
    }
    const key = `${id} ${JSON.stringify(payload)}`;
    const known = history.get(key) ?? ask();
    history.set(key, known);
    return await known;
  };
  const host = fakeConsole(
    async (id, payload) =>
      await (instead.get(id)?.() ?? recorded(id, asPayload(payload)))
  );
  const { open } = modelsTab(host);
  const answers = (contract: Named, answer: Answer) => {
    instead.set(contract.id, answer);
  };
  const visit = async () => {
    const { container, leave } = await open();
    await settle();
    return { ...seen(container), container, leave };
  };
  return {
    answers,
    /** What the fixture answers from now on, for every read or for these. */
    answersAgain: (contracts: readonly Named[] = READS) => {
      for (const { id } of contracts) {
        instead.delete(id);
      }
    },
    /** From now on these are never answered. */
    hold: (contracts: readonly Named[] = READS) => {
      for (const contract of contracts) {
        answers(contract, waits);
      }
    },
    host,
    visit,
  };
};
