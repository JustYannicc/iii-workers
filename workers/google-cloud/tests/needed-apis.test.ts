// Every Google service in the repository has its APIs in the table, and the one path that reads
// their states names each of them.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import * as gmail from "../../gmail/src/service.ts";
import * as admin from "../../google-admin/src/service.ts";
import * as calendar from "../../google-calendar/src/service.ts";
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
import {
  apiName,
  apisFor,
  NEEDED_APIS,
  projectOf,
  STATES_PATH,
} from "../src/needed-apis.ts";
import * as cloud from "../src/service.ts";

const byWorker = {
  gmail: [gmail.service],
  "google-admin": [admin.service],
  "google-calendar": [calendar.service],
  "google-cloud": [
    cloud.creation,
    cloud.enabling,
    cloud.projects,
    cloud.services,
  ],
  "google-contacts": [contacts.directory, contacts.service],
  "google-docs": [docs.service],
  "google-drive": [drive.service],
  "google-forms": [forms.service],
  "google-health": health.SERVICES,
  "google-meet": [meet.service],
  "google-photos": [photos.library, photos.service],
  "google-sheets": [sheets.service],
  "google-slides": [slides.service],
  youtube: [youtube.manage, youtube.service],
};

const workers = path.resolve(import.meta.dirname, "../..");
const sourceOf = (worker: string) => {
  try {
    return readFileSync(path.join(workers, worker, "src/service.ts"), "utf-8");
  } catch {
    return "";
  }
};

test("every service of every Google worker has its APIs in the table, and the table names no other", () => {
  const ids = Object.values(byWorker).flatMap((all) =>
    all.map(({ service }) => service.id)
  );
  assert.deepEqual(
    ids.filter((id) => !NEEDED_APIS.has(id)),
    []
  );
  assert.deepEqual([...NEEDED_APIS.keys()].toSorted(), ids.toSorted());
});

test("connect asks each service for the very API the table names", () => {
  // connect's own table (its google-apis.ts) gives each description its API and a read of it.
  for (const { service } of Object.values(byWorker).flat()) {
    assert.deepEqual(
      service.api.switch === undefined ? [] : [service.api.switch.name],
      NEEDED_APIS.get(service.id),
      service.id
    );
  }
});

test("a worker that signs in through the Google suite is one this test reads", () => {
  const google = readdirSync(workers).filter((worker) =>
    sourceOf(worker).includes("suites.google(")
  );
  assert.deepEqual(google.toSorted(), Object.keys(byWorker).toSorted());
});

test("the path that reads the states names every API of the table once, within Google's 30", () => {
  const names = new URLSearchParams(STATES_PATH.split("?")[1]).getAll("names");
  const all = apisFor([...NEEDED_APIS.keys()]);
  assert.deepEqual(
    names,
    all.map((api) => `projects/{project}/services/${api}`)
  );
  assert.ok(names.length <= 30);
  assert.deepEqual(
    all.filter((api) => apiName(api) === api),
    []
  );
});

test("the APIs of a few services are named once each, and another provider's needs none", () => {
  assert.deepEqual(apisFor(["youtube", "spotify", "gmail", "youtube-manage"]), [
    "gmail.googleapis.com",
    "youtube.googleapis.com",
  ]);
});

test("a project number is read from a Google client ID alone", () => {
  assert.equal(
    projectOf("415104041262-abc123.apps.googleusercontent.com"),
    "415104041262"
  );
  assert.equal(
    projectOf("415104041262.apps.googleusercontent.com"),
    "415104041262"
  );
  for (const other of [
    "example-client",
    "abc-1.apps.googleusercontent.com",
    "415104041262-a.apps.googleusercontent.com.example.com",
  ]) {
    assert.equal(projectOf(other), undefined);
  }
});
