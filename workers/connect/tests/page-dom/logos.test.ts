// @vitest-environment happy-dom
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";

import * as Schema from "effect/Schema";
import { Connections } from "iii-effect/contract";
import { createElement } from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { logoOf } from "service-logos";
import { test } from "vitest";

import { AccountServices, InputLabel } from "../../ui/src/account-services.tsx";
import { InstalledView } from "../../ui/src/installed-view.tsx";
import { installedOf } from "../../ui/src/installed.ts";
import { StepServiceRow } from "../../ui/src/step-row.tsx";
import { IDLE } from "../../ui/src/steps.ts";
import { SuiteLogo } from "../../ui/src/suite-logo.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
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
  const letters = svg.querySelector("text")?.textContent;
  if (logo.kind === "monogram") {
    assert.equal(letters, logo.letters, id);
    assert.deepEqual(paths, [], id);
  } else {
    assert.equal(letters, undefined, `expected a mark for ${id}`);
    assert.deepEqual(
      paths,
      [logo, ...(logo.layers ?? [])].map((ink) => ink.path),
      id
    );
  }
};

const unexpected = (): never => assert.fail("Drawing a row started an action");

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

test("each enabled service and each account input has the logo of its service", () => {
  for (const { services, account, suite } of groups) {
    const group = drawSuite(services, [account], suite);
    const [row] = group.accounts;
    assert.ok(row);
    // Where every account has every service on, the list says nothing new and is left out.
    const alike = draw(createElement(AccountServices, { row, suite: group }));
    assert.equal(alike.querySelectorAll("svg").length, 0);
    // Beside an account with fewer services, it names each of this one's.
    const other = { ...row, account: "other", on: [] };
    const mixed = { ...group, accounts: [...group.accounts, other] };
    const page = draw(createElement(AccountServices, { row, suite: mixed }));
    const logos = [...page.querySelectorAll("svg")];
    assert.equal(logos.length, services.length > 1 ? services.length : 0);
    if (services.length === 1) {
      continue;
    }
    for (const { id, name, inputs } of services) {
      checkLogo(
        logos.find((svg) => svg.nextSibling?.textContent === name),
        id
      );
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

// connect::steps::list, from messages-bridges/src/registration.ts and src/networks/.
test("step rows use the network service ID even when the worker is shared", () => {
  for (const [id, name] of [
    ["messages-bridges-twitter", "X"],
    ["messages-bridges-whatsapp", "WhatsApp"],
  ] as const) {
    const page = draw(
      createElement(StepServiceRow, {
        actions: {
          answer: unexpected,
          cancel: unexpected,
          forget: unexpected,
          instead: unexpected,
          openTab: unexpected,
          rename: unexpected,
          retry: unexpected,
          start: unexpected,
        },
        phase: IDLE,
        problems: {},
        row: {
          accounts: [],
          accounts_kept: "one",
          id,
          name,
          reach: "running",
          worker: "messages-bridges",
        },
      })
    );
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
  const installed = installedOf(workers);
  const page = draw(createElement(InstalledView, { installed }));
  const rows = page.querySelectorAll("li");
  assert.ok(rows.length > 0);
  assert.equal(rows.length, installed.needing.length);
  for (const [index, { worker }] of installed.needing.entries()) {
    checkLogo(rows[index]?.querySelector("svg"), worker);
  }
});
