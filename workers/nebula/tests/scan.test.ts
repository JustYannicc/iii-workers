// Nothing a person or an agent reads names how Nebula is reached: not the contracts' schemas as
// the registry shows them, the settings, any file under src/ and tests/ (its strings, comments and
// keys, the refusals among them), the manifest, the permissions, the README nor the skill. The scan
// is proven in the watching layer's tests (workers/watching/tests/leaks.test.ts); here every file
// and every contract is shown to be read, and the names the worker publishes are pinned.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";
import {
  isContract,
  scanForLeaks,
  schemaTexts,
  serviceTexts,
} from "watching/testing";

import * as contracts from "../src/contracts.ts";
import { settings } from "../src/settings.ts";

/** Nebula's own public website: the one host a reader may see named. */
const SITE = "nebula.tv";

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
  "avatar",
  "cancel",
  "categories",
  "category",
  "cents",
  "change_plan",
  "channels",
  "charge",
  "class",
  "currency",
  "description",
  "ends_at",
  "exclusivity",
  "first",
  "following",
  "genre",
  "include_podcasts",
  "kinds",
  "links",
  "oldest_first",
  "original",
  "plan",
  "plays",
  "plus",
  "podcast",
  "query",
  "renews_at",
  "resume",
  "slug",
  "unwatched",
];

await test("every file under src/ and tests/ is read, and the docs, manifest and permissions are not empty", () => {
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
    service.texts.some(({ where }) => where === "nebula::membership::change")
  );
});

/** Whether an export carries an id, as every contract does. */
const hasId = Schema.is(Schema.Struct({ id: Schema.String }));

await test("every export with an id is a contract the scan reads, so none goes unscanned", () => {
  const withId = Object.entries(contracts).filter(([, value]) => hasId(value));
  assert.ok(withId.length > 0);
  assert.deepEqual(
    withId.filter(([, value]) => !isContract(value)).map(([name]) => name),
    []
  );
});

await test("the names the worker publishes beyond the layer's are the ones written here", () => {
  assert.deepEqual(service.published, PUBLISHED);
});

await test("nothing the worker writes for a reader names how the site is reached", () => {
  assert.deepEqual(scanForLeaks(service.texts, SITE, service.known), []);
});
