// The rules of the checklist a sign-in to several services starts from, without drawing it.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import {
  chosenInput,
  likelyRefused,
  leftOutOf,
  missingFrom,
  namesIn,
  startsTicked,
  ticksAgain,
} from "../ui/src/choices.ts";
import { offLine, usesFrom } from "../ui/src/one-flow/uses.ts";
import { signInsOf } from "../ui/src/suites.ts";
import type {
  Account,
  AccountRow,
  ServiceEntry,
  SuiteRow,
} from "../ui/src/suites.ts";

const entry = (
  id: string,
  name: string,
  more: Partial<ServiceEntry> = {}
): ServiceEntry => ({
  accounts: [],
  id,
  name,
  sign_in_url: `https://engine.example.com/connect/start?service=${id}`,
  suite: "google",
  suite_name: "Google",
  takes: "sign_in",
  ...more,
});
const SERVICES = [
  entry("gmail", "Gmail", { about: "Read and send mail" }),
  entry("google-admin", "Google Admin", {
    limited_to: "Only for Workspace administrators",
  }),
  entry("google-drive", "Google Drive"),
  entry("google-photos", "Google Photos"),
];
const [, main] = sample.accounts;
const account = (more: Partial<Account> = {}): Account => {
  assert.ok(main);
  return { ...main, services: ["gmail"], ...more };
};
const google = (
  accounts: readonly Account[] = [],
  services: readonly ServiceEntry[] = SERVICES
): SuiteRow => {
  const row = signInsOf(services, accounts, sample.clients).find(
    ({ id }) => id === "google"
  );
  assert.ok(row);
  return row;
};
/** What the list of what it may do says beside one entry. */
const aboutOf = (suite: SuiteRow, row: AccountRow, id: string) =>
  usesFrom(suite, row).find((use) => use.id === id)?.about;
const rowOf = (suite: SuiteRow) => {
  const [row] = suite.accounts;
  assert.ok(row);
  return row;
};

test("a new account starts with everything ticked, in one sign-in", () => {
  const suite = google();
  const ticked = startsTicked(suite);
  assert.deepEqual(
    [...ticked],
    ["gmail", "google-admin", "google-drive", "google-photos"]
  );
  assert.deepEqual(chosenInput(suite, ticked, {}), {
    left_out: [],
    service: "gmail",
    services: ["gmail", "google-admin", "google-drive", "google-photos"],
  });
});

test("what is unticked is left out, and the sign-in starts from a service that is asked for", () => {
  const suite = google();
  const ticked = new Set(["google-photos", "google-drive"]);
  assert.deepEqual(chosenInput(suite, ticked, { account: "work" }), {
    account: "work",
    left_out: ["gmail", "google-admin"],
    service: "google-drive",
    services: ["google-drive", "google-photos"],
  });
  assert.equal(chosenInput(suite, new Set(), {}), undefined);
});

test("an account with one service on is asked for all the others at once", () => {
  const suite = google([account()]);
  const row = rowOf(suite);
  assert.equal(
    offLine(suite, row),
    "Google Admin, Google Drive and Google Photos are off."
  );
  // What is on is asked for by connect anyway: the page names only what is new.
  assert.deepEqual(chosenInput(suite, startsTicked(suite, row), {}, row), {
    left_out: [],
    service: "google-admin",
    services: ["google-admin", "google-drive", "google-photos"],
  });
});

test("what was left out is not missing, and can still be ticked", () => {
  const suite = google([
    account({ left_out: ["google-admin", "google-photos"] }),
  ]);
  const row = rowOf(suite);
  assert.equal(offLine(suite, row), "Google Drive is off.");
  assert.deepEqual([...startsTicked(suite, row)], ["google-drive"]);
  assert.deepEqual(leftOutOf(suite, new Set(["google-admin"]), row), [
    "google-drive",
    "google-photos",
  ]);

  const finished = google([
    account({ left_out: ["google-admin", "google-photos", "google-drive"] }),
  ]);
  assert.deepEqual(missingFrom(finished, rowOf(finished)), []);
});

test("a service that is on is never sent as left out, listed now or not", () => {
  const listed = SERVICES.filter(({ id }) => id !== "google-photos");
  const suite = google(
    [
      account({
        left_out: ["google-drive", "google-photos"],
        services: ["gmail", "google-drive", "google-photos"],
      }),
    ],
    listed
  );
  const row = rowOf(suite);
  assert.deepEqual(leftOutOf(suite, new Set(), row), ["google-admin"]);
  assert.deepEqual(
    chosenInput(suite, new Set(["google-admin"]), {}, row)?.left_out,
    []
  );
});

test("a service that is not in the list now stays left out", () => {
  const suite = google([account({ left_out: ["google-admin", "stopped"] })]);
  const row = rowOf(suite);
  assert.deepEqual(
    chosenInput(suite, new Set(["google-drive"]), {}, row)?.left_out,
    ["google-admin", "google-photos", "stopped"]
  );
});

test("what the provider withheld is said on the row and in the list, and stays offered", () => {
  const suite = google([
    account({ withheld: ["google-admin", "google-drive"] }),
  ]);
  const row = rowOf(suite);
  const withheld = /Google did not allow it at the last sign-in/u;
  assert.match(aboutOf(suite, row, "google-drive") ?? "", withheld);
  assert.doesNotMatch(aboutOf(suite, row, "google-photos") ?? "", withheld);
  assert.equal(missingFrom(suite, row).length, 3);
  // Said on the row even while nothing can be turned on.
  assert.equal(
    offLine(suite, { ...row, turnOn: [] }),
    "Google Admin and Google Drive are off."
  );
});

test("what an account can never use is said one way only, and not at all once the person left it out", () => {
  const who = ["ada", "gmail.com"].join("@");
  assert.ok(main);
  const drawn = (choice: Partial<Account>) => {
    const suite = google(
      [account({ identity: { ...main.identity, name: who }, ...choice })],
      SERVICES.map((each) =>
        each.id === "google-admin" ? { ...each, not_for: ["gmail.com"] } : each
      )
    );
    return [suite, rowOf(suite)] as const;
  };
  const withheld = drawn({ withheld: ["google-admin"] });
  assert.doesNotMatch(offLine(...withheld) ?? "", /Google Admin/u);
  const said = aboutOf(...withheld, "google-admin") ?? "";
  assert.match(said, /^Can't be used with this account\./u);
  assert.doesNotMatch(said, /did not allow/u);
  const left = drawn({ left_out: ["google-admin"] });
  assert.doesNotMatch(aboutOf(...left, "google-admin") ?? "", /Can't be used/u);
  assert.ok(!missingFrom(...left).some(({ id }) => id === "google-admin"));
});

test("a long list of names is cut to the first ones and how many more", () => {
  assert.equal(namesIn(["A"]), "A");
  assert.equal(namesIn(["A", "B", "C", "D"]), "A, B, C and D");
  assert.equal(namesIn(["A", "B", "C", "D", "E", "F"]), "A, B, C and 3 more");
});

test("a service that sends the access elsewhere is never ticked by itself, nor called missing", () => {
  const suite = google(
    [account({ services: ["gmail", "google-drive"] })],
    [
      ...SERVICES.slice(0, 1),
      ...SERVICES.slice(2, 3),
      entry("stray", "Stray", { sends_to: "example.org" }),
    ]
  );
  const row = rowOf(suite);
  assert.deepEqual([...startsTicked(suite)], ["gmail", "google-drive"]);
  assert.deepEqual(missingFrom(suite, row), []);
  // The person can still turn it on.
  assert.deepEqual(chosenInput(suite, new Set(["stray"]), {}, row)?.services, [
    "stray",
  ]);
});

test("a service of a worker the suite is not of starts unticked, and its line begins with whose it is", () => {
  const services = [
    ...SERVICES.slice(0, 1),
    ...SERVICES.slice(2, 3),
    entry("notes-helper", "Notes helper", {
      about: "Made by Google",
      added_by: { could_use: "Gmail", worker: "notes-helper" },
    }),
    entry("odd", "Odd", { added_by: {} }),
  ];
  const suite = google([account()], services);
  const row = rowOf(suite);
  assert.deepEqual([...startsTicked(suite)], ["gmail", "google-drive"]);
  // Neither missing nor a choice of the person's: the row offers no press that takes it along.
  assert.deepEqual(
    missingFrom(suite, row).map(({ id }) => id),
    ["google-drive"]
  );
  assert.deepEqual(leftOutOf(suite, new Set(["google-drive"]), row), []);
  assert.equal(
    aboutOf(suite, row, "notes-helper"),
    "From the worker notes-helper. It could use Gmail as you. Made by Google."
  );
  assert.equal(
    aboutOf(suite, row, "odd"),
    "From a worker iii can't name. It could use this whole Google account as you."
  );
  // The person can still turn it on.
  assert.deepEqual(
    chosenInput(suite, new Set(["notes-helper"]), {}, row)?.services,
    ["notes-helper"]
  );
});

test("after a refusal the same sign-in goes on without the ones only some accounts can use", () => {
  const suite = google();
  const asked = {
    account: "work",
    left_out: ["google-photos"],
    service: "google-admin",
    services: ["google-admin", "google-drive"],
  };
  const likely = likelyRefused(suite, asked);
  assert.deepEqual(
    likely.map(({ name }) => name),
    ["Google Admin"]
  );
  // The likely ones are left out, and the rest is asked for as before.
  const ticked = new Set(
    asked.services.filter((id) => !likely.some((each) => each.id === id))
  );
  assert.deepEqual(chosenInput(suite, ticked, { account: "work" }), {
    account: "work",
    left_out: ["gmail", "google-admin", "google-photos"],
    service: "google-drive",
    services: ["google-drive"],
  });
});

test("a service that says why starts unticked, is not missing, and can be ticked", () => {
  const services = SERVICES.map((each) =>
    each.id === "google-drive"
      ? { ...each, unticked_because: "It changes the account itself" }
      : each
  );
  const suite = google([account()], services);
  const row = rowOf(suite);
  assert.equal(startsTicked(suite).has("google-drive"), false);
  assert.deepEqual(
    missingFrom(suite, row).map(({ id }) => id),
    ["google-admin", "google-photos"]
  );
  assert.deepEqual(
    chosenInput(suite, new Set(["google-drive"]), {}, row)?.services,
    ["google-drive"]
  );
});

/** The suite with one account, Drive described with `more`. */
const withDrive = (more: Partial<ServiceEntry>, choice: Partial<Account>) =>
  google(
    [account(choice)],
    SERVICES.map((each) =>
      each.id === "google-drive" ? { ...each, ...more } : each
    )
  );

test("only what the person changed is left out: one that starts unticked is ticked once it no longer does", () => {
  const reason = { unticked_because: "It may not work yet" };
  const leftOut = (choice: Partial<Account>) => {
    const suite = withDrive(reason, choice);
    const row = rowOf(suite);
    // Photos is unticked by the person, Drive stays as it started.
    return leftOutOf(suite, new Set(["google-admin"]), row);
  };
  assert.deepEqual(leftOut({}), ["google-photos"]);
  // Left out before, or withheld and then left unticked: the person's choice, so it is kept.
  assert.deepEqual(leftOut({ left_out: ["google-drive"] }), [
    "google-drive",
    "google-photos",
  ]);
  assert.deepEqual(leftOut({ withheld: ["google-drive"] }), [
    "google-drive",
    "google-photos",
  ]);

  // Its reason is gone with a newer worker: ticked by itself, and offered on the row.
  const later = withDrive({}, { left_out: leftOut({}) });
  const row = rowOf(later);
  assert.deepEqual(
    [...startsTicked(later, row)],
    ["google-admin", "google-drive"]
  );
  assert.deepEqual(
    missingFrom(later, row).map(({ id }) => id),
    ["google-admin", "google-drive"]
  );
});

test("a sign-in that came to nothing keeps its ticks, for its own account and while none is on", () => {
  const asked = {
    account: "main",
    service: "google-drive",
    services: ["google-drive"],
  };
  const suite = google([account()]);
  const row = rowOf(suite);
  assert.deepEqual(
    [...(ticksAgain(asked, "main", row) ?? [])],
    ["google-drive"]
  );
  assert.equal(ticksAgain(asked, "work"), undefined);
  assert.equal(ticksAgain(undefined, "main", row), undefined);
  const added = google([account({ services: ["gmail", "google-drive"] })]);
  assert.equal(ticksAgain(asked, "main", rowOf(added)), undefined);
});

test("a known limit is said beside each service it is for, and not beside the others", () => {
  const limit = "It may be refused beside others";
  const services = SERVICES.map((each) =>
    each.id === "gmail" ? each : { ...each, known_limit: limit }
  );
  const suite = google(
    [account({ services: ["gmail", "google-drive", "google-photos"] })],
    services
  );
  const row = rowOf(suite);
  assert.equal(aboutOf(suite, row, "google-drive")?.includes(limit), true);
  assert.equal(aboutOf(suite, row, "google-photos")?.includes(limit), true);
  assert.ok(aboutOf(suite, row, "gmail")?.includes(limit) !== true);
});

test("no checklist for one service, a key, a declared suite, or a service that waits", () => {
  assert.equal(google([], SERVICES.slice(0, 1)).choices, undefined);
  assert.equal(
    google(
      [],
      SERVICES.map((each) => ({ ...each, takes: "key" as const }))
    ).choices,
    undefined
  );
  assert.equal(
    google(
      [],
      SERVICES.map((each) => ({
        ...each,
        declared: { kind: "key", owner: "running", readers: "owner" } as const,
      }))
    ).choices,
    undefined
  );
  const waits = google(
    [],
    [
      ...SERVICES,
      entry("google-tasks", "Google Tasks", {
        connecting: { not_yet: "It waits for its app." },
      }),
    ]
  );
  assert.equal(waits.choices?.length, 4);
});

test("what an account may do names the workers besides a service's own that send through it", () => {
  const suite = google(
    [account()],
    SERVICES.map((each) =>
      each.id === "gmail" ? { ...each, also_sent_by: ["newsletter"] } : each
    )
  );
  const row = rowOf(suite);
  assert.match(
    aboutOf(suite, row, "gmail") ?? "",
    /The worker newsletter may use it too\.$/u
  );
  assert.doesNotMatch(
    aboutOf(suite, row, "google-drive") ?? "",
    /may use it too/u
  );
});
