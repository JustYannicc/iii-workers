// @vitest-environment happy-dom
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";

import * as Schema from "effect/Schema";
import { ConsolePage } from "iii-effect-ui/react";
import { fakeConsole } from "iii-effect-ui/testing";
import { Connections } from "iii-effect/connections-contract";
import { createElement } from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ICONS, logoOf } from "service-logos";
import { test } from "vitest";

import { InputLabel } from "../../ui/src/account-inputs.tsx";
import { RowLogo } from "../../ui/src/connection-logo.tsx";
import { AppRow } from "../../ui/src/one-flow/app-row.tsx";
import { SuiteLogo } from "../../ui/src/suite-logo.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { answers } from "../service-answers.ts";
import { audible, groups, singles } from "./logo-services.ts";

const draw = (element: ReactElement) =>
  new DOMParser().parseFromString(renderToStaticMarkup(element), "text/html");

// Compare the actual painted paths, excluding any clip paths in the definitions.
const checkLogo = (svg: Element | null | undefined, id: string) => {
  assert.ok(svg, `missing logo for ${id}`);
  const logo = logoOf(id);
  const paths = [...svg.querySelectorAll("path")].flatMap((path) =>
    path.closest("defs") ? [] : [path.getAttribute("d")]
  );
  assert.equal(svg.querySelector("text"), null, `initials for ${id}`);
  // Until its site icon is there, a service without a mark shows the plug.
  assert.deepEqual(
    paths,
    logo.kind === "none"
      ? [ICONS["own-service"].path]
      : [logo, ...(logo.layers ?? [])].map((ink) => ink.path),
    id
  );
};

const drawSuite = (
  services: readonly ServiceEntry[],
  accounts: readonly Account[],
  id: string
) => {
  const rows = suitesOf(services, accounts);
  assert.equal(rows.length, 1, id);
  const [suite] = rows;
  assert.ok(suite);
  assert.equal(suite.id, id);
  const page = draw(createElement(SuiteLogo, { suite }));
  checkLogo(page.querySelector("svg"), id);
  return suite;
};

test("single sign-ins and the combined Audible row use their suite IDs", () => {
  for (const entry of singles) {
    drawSuite([entry], [], entry.id);
  }
  drawSuite(audible, [], "audible-app");
});

test("each account input has the logo of its service, where several share a sign-in", () => {
  for (const { services, account, suite } of groups) {
    const group = drawSuite(services, [account], suite);
    const [row] = group.accounts;
    assert.ok(row);
    if (services.length === 1) {
      continue;
    }
    for (const { id, name, inputs } of services) {
      for (const field of inputs ?? []) {
        const input = row.inputs.find((each) => each.name === field.name);
        assert.ok(input);
        const label = draw(createElement(InputLabel, { input, suite: group }));
        checkLogo(label.querySelector("svg"), id);
        assert.equal(
          label.querySelector("span")?.textContent,
          `${field.label} · ${name}`
        );
      }
    }
  }
});

test("a more specific ID keeps the longest matching brand, including Luma when available", () => {
  assert.equal(logoOf("google-maps").kind, "icon");
  for (const [id, brand] of [
    ["google-maps-routes", "google-maps"],
    ["plex-tv", "plex"],
    ["luma-api", "luma"],
    ["luma-feed", "luma"],
  ] as const) {
    assert.deepEqual(logoOf(id), logoOf(brand), id);
  }
});

// The ids connect::steps::list answers, from messages-bridges/src/registration.ts and src/networks/.
test("step rows use the network service ID even when the worker is shared", () => {
  for (const id of [
    "messages-bridges-signal",
    "messages-bridges-twitter",
    "messages-bridges-whatsapp",
  ]) {
    const page = draw(createElement(RowLogo, { service: id }));
    checkLogo(page.querySelector("svg"), id);
  }
});

// connect::connections::list, using the declarations each installed worker serves.
test("the installed list uses each worker ID before any step rows are shown", () => {
  const manifest = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ connections: Connections, name: Schema.String })
    )
  );
  const workers = globSync("../*/package.json").map((file) => {
    const { name, connections } = manifest(readFileSync(file, "utf-8"));
    return { needs: connections.needs, worker: name };
  });
  assert.ok(workers.length > 0);
  for (const app of workers) {
    const page = draw(
      createElement(ConsolePage, {
        children: createElement(AppRow, { app }),
        host: fakeConsole(answers(workers)),
      })
    );
    checkLogo(page.querySelector("svg"), app.worker);
  }
});

/** A key given once, as whoever runs the engine declared it. */
const declared = (id: string, name: string, logo?: string): ServiceEntry => {
  const copy = {
    kind: "one_time",
    owner: "running",
    readers: "owner",
  } as const;
  return {
    accounts: [],
    declared: logo === undefined ? copy : { ...copy, logo },
    id,
    name,
    sign_in_url: `https://engine.example.com/connect/start?service=${id}`,
    suite: id,
    suite_name: name,
    takes: "key",
  };
};

test("a declared row wears the logo its declaration names, else its own id's, else the plug", () => {
  for (const [entry, id] of [
    [declared("home-exit-node", "Home exit node", "tailscale"), "tailscale"],
    [declared("cloudflare-dns", "Cloudflare DNS"), "cloudflare"],
    // No logo of its own and no known id: the plug, never its initials.
    [declared("home-exit-node", "Home exit node"), "own-service"],
  ] as const) {
    const [suite] = suitesOf([entry], []);
    assert.ok(suite);
    const page = draw(createElement(SuiteLogo, { suite }));
    checkLogo(page.querySelector("svg"), id);
  }
});
