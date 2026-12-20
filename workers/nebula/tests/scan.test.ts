// Scan every file for private service details. Public Library paths also appear in the
// page description and synthetic markup. Contracts and docs still get the full scan.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";
import {
  isContract,
  scanForLeaks,
  schemaTexts,
  serviceTexts,
} from "watching/testing";

import * as contracts from "../src/contracts.ts";
import { home } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { explore, nebula } from "../src/site.ts";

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
  // The names of Connect, web-sessions and iii contract fields and failures.
  "web_session",
  "needs_sign_in",
  "needs_person",
  "sign_in_by_hand",
  "nobody_else",
  "AccountNotFound",
  "NeedsPerson",
  "PageChanged",
  "UnexpectedPage",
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
    service.texts.some(({ where }) => where === "nebula::membership::change")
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

const PUBLIC_PATH = /\/[a-z][a-z0-9/-]*/gu;
const FIXTURE =
  /^\/(?:videos\/(?:personal|work|second|valid)?|creator|show(?:\/pilot)?|unexpected|explore\/videos)$/u;

test("only public page paths are used in the integration and its fixtures", () => {
  const paths = new Set(nebula.site.pages);
  const texts = service.texts.map((entry) => {
    if (entry.comment === true || entry.key === true) {
      return entry;
    }
    const { where, text } = entry;
    if (where === "src/service.ts" && text === home) {
      return { ...entry, text: SITE };
    }
    if (
      where === "src/site.ts" ||
      where === "src/service.ts" ||
      where === "src/library.ts" ||
      where === "tests/library.test.ts"
    ) {
      return {
        ...entry,
        text: text.replaceAll(PUBLIC_PATH, (part) =>
          paths.has(part) ||
          part === explore ||
          (where === "tests/library.test.ts" && FIXTURE.test(part))
            ? " "
            : part
        ),
      };
    }
    return entry;
  });
  assert.deepEqual(scanForLeaks(texts, SITE, service.known), []);
});
