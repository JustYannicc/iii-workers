import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

import { configure } from "../src/clients.ts";
import { fixture } from "./fixture.ts";

const origin = "https://example.com";
const unrelated = {
  providerInstances: { personal: { driver: "codex" } },
  mcpServers: { first: { command: "one" } },
};

const installed = (client: "codex" | "t3") => {
  const { home, rt } = fixture();
  const settings = path.join(home, ".t3", "userdata", "settings.json");
  const profile = path.join(home, ".codex", "pools.config.toml");
  const file = client === "codex" ? profile : settings;
  mkdirSync(path.dirname(settings), { recursive: true });
  writeFileSync(settings, JSON.stringify(unrelated));
  configure(rt, client, origin, false);
  const read = () => readFileSync(file, "utf-8");
  const current = read();
  const option =
    client === "codex"
      ? 'web_search = "disabled"\n'
      : "-c 'web_search=\\\"disabled\\\"' ";
  expect(current).toContain(option);
  const old = current.replace(option, "");
  const folder = path.join(home, ".config", "pools");
  const [record] = readdirSync(folder);
  if (record === undefined) {
    throw new Error("Missing installation record");
  }
  const legacy = () => {
    writeFileSync(file, old);
    writeFileSync(
      path.join(folder, record),
      JSON.stringify({ node: rt.node, script: rt.script })
    );
  };
  const removed = () => {
    expect(existsSync(profile)).toBe(false);
    expect(JSON.parse(readFileSync(settings, "utf-8"))).toEqual(unrelated);
  };
  return { file, old, legacy, removed, read, option, rt };
};

it.each(["codex", "t3"] as const)(
  "upgrades the previous %s profile with a relocated helper",
  (client) => {
    const f = installed(client);
    f.legacy();
    const upgraded = {
      ...f.rt,
      node: "/opt/new/node",
      script: "/opt/new/pools.js",
    };
    configure(upgraded, client, origin, false);
    const updated = f.read();
    expect(updated).toContain(f.option);
    expect(updated).toContain(upgraded.script);
    expect(updated).not.toContain(f.rt.script);
    configure(upgraded, client, origin, false);
    expect(f.read()).toBe(updated);
    configure(f.rt, client, origin, true);
    f.removed();
  }
);

it.each(["codex", "t3"] as const)(
  "undo recognizes an unchanged legacy %s profile",
  (client) => {
    const f = installed(client);
    f.legacy();
    configure({ ...f.rt, node: "/opt/new/node" }, client, origin, true);
    f.removed();
  }
);

it.each(["codex", "t3"] as const)(
  "keeps edits to current and old %s profiles",
  (client) => {
    const f = installed(client);
    const refuse = (edited: string) => {
      writeFileSync(f.file, edited);
      for (const undo of [false, true]) {
        expect(() => configure(f.rt, client, origin, undo)).toThrow("changed");
        expect(f.read()).toBe(edited);
      }
    };
    refuse(f.old);
    f.legacy();
    refuse(f.old.replace(f.rt.script, "/opt/other/pools.js"));
  }
);
