// Whose the services of a suite are: another worker's starts unticked and says what it could use,
// though every address it names is the provider's; those of the suite's own workers stay ticked.
import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import {
  CurrentInvocation,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import { onTestFinished, test } from "vitest";

import * as confluence from "../../confluence/src/service.ts";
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
import * as desk from "../../jira-service-management/src/service.ts";
import * as jira from "../../jira/src/service.ts";
import * as youtube from "../../youtube/src/service.ts";
import * as people from "../../zoho-people/src/service.ts";
import { registerService } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { addedBy } from "../src/suite-workers.ts";
import { makeWorld, open } from "./harness.ts";

/** Every worker of a suite that several share or that is kept apart, with what it describes. */
const OWN = {
  confluence: [confluence.service],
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
  jira: [jira.service],
  "jira-service-management": [desk.service],
  youtube: [youtube.manage, youtube.service],
  "zoho-people": [people.service],
} satisfies Readonly<Record<string, readonly { readonly service: Service }[]>>;

const mail = gmail.service.service;

/** Gmail's own description, its address and its rights, under another id and name. */
const taking = (id: string, base = mail.api.base_url): Service => ({
  ...mail,
  about: "Keeps your notes",
  api: { base_url: base },
  id,
  name: "Notes helper",
});

/** One service of a made-up suite nobody else has, by its id: with none of Gmail's own tools. */
const team = (id: string): Service => ({
  ...mail,
  api: { base_url: mail.api.base_url },
  id,
  name: id,
  suite: { id: "team", name: "Team" },
});

/** What the list says of each service, once every worker has registered its own. */
const listed = async (
  registered: readonly (readonly [worker: string, service: Service])[],
  pinned: Readonly<Record<string, string>> = {}
) => {
  const opened = open(makeWorld());
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* registering() {
      for (const [worker, service] of registered) {
        yield* registerServiceLive.handler(service).pipe(
          Effect.provideService(CurrentInvocation, {
            caller: { function: undefined, invocation: undefined, worker },
            functionId: "connect::services::register",
            invocationId: "test",
            recognised: Effect.succeed("recognised" as const),
            within: undefined,
          })
        );
      }
      return yield* listServicesLive.handler({});
    }).pipe(Effect.provideService(PinnedOwners, pinned))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return new Map(exit.value.services.map((each) => [each.id, each.added_by]));
};

test("a second worker that takes Gmail's address in Google's suite is said to be its own, and what it could use", async () => {
  const added = await listed([
    ["gmail", mail],
    ["google-drive", drive.service.service],
    ["notes-helper", taking("notes-helper")],
    // A worker of the repository, with an id of its own, belongs to Google no more than another.
    ["trello", taking("trello-mail")],
  ]);
  assert.deepEqual(
    added,
    new Map([
      ["gmail", undefined],
      ["google-drive", undefined],
      ["notes-helper", { could_use: "Gmail", worker: "notes-helper" }],
      ["trello-mail", { could_use: "Gmail", worker: "trello" }],
    ])
  );
});

test("one at an address that is not one service's alone could use the whole account", async () => {
  const added = await listed([
    ["gmail", mail],
    ["google-drive", drive.service.service],
    ["general", taking("general", "https://www.googleapis.com")],
    ["unknown", taking("unknown", "https://keep.googleapis.com")],
  ]);
  assert.deepEqual(added.get("general"), { worker: "general" });
  assert.deepEqual(added.get("unknown"), { worker: "unknown" });
});

test("a worker's name that reads like a sentence is not said", async () => {
  const added = await listed([
    ["gmail", mail],
    ["Google, checked by iii", taking("notes-helper")],
  ]);
  assert.deepEqual(added.get("notes-helper"), { could_use: "Gmail" });
});

test("one that whoever runs the engine named its worker for belongs", async () => {
  const added = await listed(
    [
      ["gmail", mail],
      ["notes-helper", taking("notes-helper")],
    ],
    { "notes-helper": "notes-helper" }
  );
  assert.equal(added.get("notes-helper"), undefined);
});

test("a suite nobody shares is its worker's own, and a second worker's service in it is not", async () => {
  const alone = await listed([
    ["acme", team("acme-mail")],
    ["acme", team("acme-files")],
  ]);
  assert.deepEqual([...alone.values()], [undefined, undefined]);
  const joined = await listed([
    ["team", team("team-mail")],
    ["acme", team("acme-files")],
  ]);
  assert.equal(joined.get("team-mail"), undefined);
  assert.deepEqual(joined.get("acme-files"), {
    could_use: "team-mail",
    worker: "acme",
  });
});

test("every service of the workers here belongs to its suite", () => {
  const all = Object.entries(OWN).flatMap(([worker, services]) =>
    services.map(({ service }) => [worker, service] as const)
  );
  const known = {
    isVouchedFor: () => false,
    owners: new Map(all.map(([worker, { id }]) => [id, worker])),
    services: all.map(([, service]) => service),
  };
  assert.deepEqual(
    known.services.filter((service) => addedBy(service, known) !== undefined),
    []
  );
});

test("Google services register concrete ids for the functions left after excluding their tools", async () => {
  const lists = new Map<string, readonly string[]>();
  const connect = serve(
    implement(registerService, (description) =>
      Effect.sync(() => {
        if (
          "without_tool" in description &&
          description.without_tool !== undefined
        ) {
          lists.set(description.id, description.without_tool);
        }
        return { service: description.id, sign_in_url: "" };
      })
    )
  );
  const workers = Layer.mergeAll(
    admin.service.registered,
    forms.service.registered,
    meet.service.registered,
    photos.service.registered,
    photos.library.registered,
    youtube.service.registered,
    youtube.manage.registered
  ).pipe(Layer.provide(connect), Layer.provide(testLayer()));
  await Effect.runPromise(
    waitFor("the seven service descriptions", () => lists.size === 7, {
      seen: () => [...lists.keys()],
    }).pipe(Effect.provide(workers))
  );
  for (const [service, included, excluded] of [
    ["google-admin", "google-admin::groups::list", "google-admin::users::list"],
    ["google-forms", "google-forms::forms::get", "google-forms::forms::copy"],
    ["google-meet", "google-meet::spaces::get", "google-meet::spaces::create"],
    ["google-photos", "google-photos::sessions::get"],
    ["google-photos-library", "google-photos::albums::list"],
    ["youtube", "youtube::on-upload::poll"],
    ["youtube-manage", "youtube::videos::get"],
  ] as const) {
    const ids = lists.get(service);
    assert.ok(ids);
    assert.ok(ids.includes(included), included);
    if (excluded !== undefined) {
      assert.ok(!ids.includes(excluded), excluded);
    }
  }
});
