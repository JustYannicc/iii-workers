import { ConsolePage, useAtom } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";

import { poolMode } from "../../src/pool-contracts.ts";
import { GatewayPage } from "../src/page.tsx";
import { clock } from "../src/state.ts";
import type { Account } from "../src/types.ts";
import { fixtureConsole } from "./client.ts";
import { coolingReadings, oldReadings } from "./readings.ts";
import { sceneOf } from "./resets.ts";
import { fixtureAccounts, fixtureNow } from "./usage-rows.ts";

const fixtureClock = { read: () => fixtureNow };

const scenes = new Map<string | null, readonly Account[]>([
  ["old", oldReadings],
  ["cooling", coolingReadings],
]);

const query = new URLSearchParams(window.location.search);
const target = document.querySelector<HTMLElement>("[data-iii-ui=gateway]");
if (target === null) {
  throw new Error("Missing fixture mount");
}
const root = createRoot(target);
const host =
  query.get("state") === "team"
    ? fakeConsole((id) => {
        if (id !== poolMode.id) {
          throw new Error("Unexpected personal read");
        }
        return { mode: "team" };
      })
    : fixtureConsole({
        resets: sceneOf(query.get("resets")),
        empty: query.get("state") === "empty",
        fail: query.get("state") === "failed",
        delay: query.get("state") === "loading" ? 1200 : 0,
        listed: scenes.get(query.get("readings")) ?? fixtureAccounts,
        historyOff: query.get("history") === "off",
      });

const FixturePage = () => {
  const [{ read }, setClock] = useAtom(clock);
  useEffect(() => {
    setClock(fixtureClock);
  }, [setClock]);
  return read() === fixtureNow ? (
    <GatewayPage
      panelSide="left"
      tabId=""
      onRequestClose={() => {
        root.unmount();
      }}
    />
  ) : null;
};

root.render(
  <ConsolePage host={host}>
    <FixturePage />
  </ConsolePage>
);
