// The registry, docs and refusal messages describe the service to a reader. Browser
// selectors, paths and the matching synthetic HTML belong only to the site adapter and tests.
import assert from "node:assert/strict";

import { AccountStatus } from "connect/contracts";
import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";
import {
  isContract,
  scanForLeaks,
  schemaTexts,
  serviceTexts,
} from "watching/testing";
import { check } from "web-sessions/contracts";
import { Failure, UnexpectedPage } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };
import * as contracts from "../src/contracts.ts";
import { web } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { collectionSteps, dropout, storefront, listSlug } from "../src/site.ts";

/** Dropout's own public website: the one host a reader may see named. */
const SITE = "dropout.tv";

/**
 * What person-approval publishes in this worker's contracts: its failure, its type's name and the
 * reasons it gives, and its describe function's fields.
 */
const APPROVAL = new Set([
  ...schemaTexts(NeedsPersonApproval).names,
  ...schemaTexts(NeedsPersonApproval).definitions,
  ...schemaTexts(contracts.describeMembershipChange.output).names,
  "arguments",
  // The gate stand-in's modes (person-approval/testing), which the approval test names.
  "person_allows",
  "allow_rule",
]);

const service = serviceTexts({
  contracts: Object.values(contracts).filter(isContract),
  products: ["SQLite"],
  root: new URL("../", import.meta.url),
  settings,
  shared: APPROVAL,
});

/**
 * The names the worker publishes beyond the layer's: its own fields, literals and settings. Each is
 * trusted by the scan, so a new one is a deliberate change made here.
 */
const PUBLISHED = [
  "action",
  "active",
  "cancel",
  "cents",
  "change_plan",
  "charge",
  "currency",
  "description",
  "ends_at",
  "locked",
  "main",
  "plan",
  "plays",
  "profiles",
  "query",
  "renews_at",
  "resume",
  "seasons",
  "series",
];

test("every file under src/ and tests/ is read, and the docs, manifest and permissions are not empty", () => {
  assert.deepEqual(service.read, service.files);
  assert.ok(service.read.includes("src/refusals.ts"));
  for (const where of [
    "README.md",
    "iii-permissions.yaml",
    "iii.worker.yaml",
    "skills/SKILL.md",
  ]) {
    assert.ok(
      service.texts.some(
        (text) => text.where === where && text.text.trim() !== ""
      )
    );
  }
  assert.ok(
    service.texts.some(({ where }) => where === "dropout::membership::change")
  );
});

/** Whether an export carries an id, as every contract does. */
const hasId = Schema.is(Schema.Struct({ id: Schema.String }));

test("every export with an id is a contract the scan reads, so none goes unscanned", () => {
  const withId = Object.entries(contracts).filter(([, value]) => hasId(value));
  assert.ok(withId.length > 0);
  assert.deepEqual(
    withId.filter(([, value]) => !isContract(value)).map(([name]) => name),
    []
  );
});

test("the names the worker publishes beyond the layer's are the ones written here", () => {
  assert.deepEqual(service.published, PUBLISHED);
});

test("the public contracts, settings, docs and refusals keep site details private", () => {
  // A selector and a path used to make the request are implementation data.
  // Match only the actual site description and read steps, never docs or errors.
  const [, page, cards, ...counts] = collectionSteps("");
  const siteData = new Set([
    storefront,
    ...dropout.site.pages,
    listSlug,
    cards.each,
    ...counts.map(({ each }) => each),
    ...Object.values(page.fields).map(({ css }) => css),
    ...Object.values(cards.fields).map(({ css }) => css),
  ]);
  const internal = new Set([
    ...AccountStatus.literals,
    ...schemaTexts(check.output).names,
    ...schemaTexts(Failure).names,
    ...schemaTexts(UnexpectedPage).names,
    ...manifest.connections.needs,
    web.service.auth.type,
    contracts.watchingAddToList.onBehalf,
  ]);
  const published = service.texts.filter(({ where, text, key, comment }) => {
    if (key === true || comment === true) {
      return true;
    }
    if (
      (where === "src/service.ts" || where === "tests/registration.test.ts") &&
      text === web.service.vendor_site
    ) {
      return false;
    }
    if (where === "src/site.ts") {
      return !siteData.has(text);
    }
    if (
      (where === "tests/lists.test.ts" ||
        where === "tests/collection.test.ts" ||
        where === "tests/storefront.ts" ||
        where === "tests/paging.test.ts") &&
      (text.trimStart().startsWith("/") || text.includes("<"))
    ) {
      return false;
    }
    return (
      ![
        "src/service.ts",
        "src/lists.ts",
        "tests/lists.test.ts",
        "tests/collection.test.ts",
        "tests/registration.test.ts",
        "tests/storefront.ts",
      ].includes(where) || !internal.has(text)
    );
  });
  assert.deepEqual(scanForLeaks(published, SITE, service.known), []);
});
