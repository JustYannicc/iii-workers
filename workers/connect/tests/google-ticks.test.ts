// What the Google workers' own descriptions make of the checklist: everything ticked, and none that
// would send a Google token anywhere but to Google.
import assert from "node:assert/strict";

import { test } from "vitest";

import * as gmail from "../../gmail/src/service.ts";
import * as admin from "../../google-admin/src/service.ts";
import * as calendar from "../../google-calendar/src/service.ts";
import * as cloud from "../../google-cloud/src/service.ts";
import * as contacts from "../../google-contacts/src/service.ts";
import * as docs from "../../google-docs/src/service.ts";
import * as drive from "../../google-drive/src/service.ts";
import * as forms from "../../google-forms/src/service.ts";
import * as health from "../../google-health/src/service.ts";
import * as meet from "../../google-meet/src/service.ts";
import * as photos from "../../google-photos/src/service.ts";
import * as sheets from "../../google-sheets/src/service.ts";
import * as slides from "../../google-slides/src/service.ts";
import * as youtube from "../../youtube/src/service.ts";
import { cannotUse, sendsTo, whyNotWords } from "../src/service-choice.ts";

/** What private Google accounts end in, which no Workspace manages. */
const PRIVATE_MAIL = "gmail.com";

const all = [
  admin.service,
  calendar.service,
  cloud.creation,
  cloud.enabling,
  cloud.projects,
  cloud.services,
  contacts.directory,
  contacts.service,
  docs.service,
  drive.service,
  forms.service,
  gmail.service,
  ...health.SERVICES,
  meet.service,
  photos.library,
  photos.service,
  sheets.service,
  slides.service,
  youtube.manage,
  youtube.service,
].map(({ service }) => service);

test("every Google service starts ticked", () => {
  assert.deepEqual(
    all.filter(
      (service) =>
        sendsTo(service, true) !== undefined ||
        service.unticked_because !== undefined
    ),
    []
  );
});

test("Google Cloud and Google Health are kept apart, and only a Workspace service leaves private Gmail out", () => {
  const apart = Map.groupBy(all, ({ suite }) => suite?.id);
  assert.deepEqual(
    new Set(apart.keys()),
    new Set(["google", "google-cloud", "google-health"])
  );
  assert.equal(apart.get("google-cloud")?.length, 4);
  assert.equal(apart.get("google-health")?.length, health.SERVICES.length);
  assert.deepEqual(
    all.flatMap((each) =>
      cannotUse(each, `ada@${PRIVATE_MAIL}`) ? [each.id] : []
    ),
    ["google-admin", "google-contacts-directory"]
  );
  assert.ok(!all.some((each) => cannotUse(each, "ada@example.com")));
});

test("each says what it is for in words connect takes, and sends its token to Google alone", () => {
  for (const service of all) {
    assert.ok(service.about !== undefined, service.id);
    assert.equal(whyNotWords(service), undefined, service.id);
    assert.equal(sendsTo(service, true), undefined, service.id);
  }
});
