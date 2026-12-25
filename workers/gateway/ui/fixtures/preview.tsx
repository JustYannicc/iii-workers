import { ConsolePage, useAtom } from "iii-effect-ui/react";
import { useEffect } from "react";
import { createRoot } from "react-dom/client";

import { GatewayPage } from "../src/page.tsx";
import { clock } from "../src/state.ts";
import type { Account } from "../src/types.ts";
import { fixtureConsole } from "./client.ts";
import { coolingReadings, oldReadings } from "./readings.ts";
import { sceneOf } from "./resets.ts";
import { teamConsole } from "./team.ts";
import type { TeamScene } from "./team.ts";
import { fixtureAccounts, fixtureNow } from "./usage-rows.ts";

const fixtureClock = { read: () => fixtureNow };

const scenes = new Map<string | null, readonly Account[]>([
  ["old", oldReadings],
  ["cooling", coolingReadings],
]);

const teamScenes = new Map<string | null, TeamScene>([
  ["young", "young"],
  ["warning", "warning"],
  ["failed", "failed"],
]);

const query = new URLSearchParams(window.location.search);
const target = document.querySelector<HTMLElement>("[data-iii-ui=gateway]");
if (target === null) {
  throw new Error("Missing fixture mount");
}
const root = createRoot(target);
const host =
  query.get("state") === "team"
    ? teamConsole(teamScenes.get(query.get("scene")) ?? "figures")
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
