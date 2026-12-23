// The rules of the checklist a sign-in to several services starts from, without drawing it.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import {
  addLabel,
  cannotLine,
  chosenInput,
  limitLines,
  likelyRefused,
  leftOutOf,
  missingFrom,
  namesIn,
  startsTicked,
  ticksAgain,
  without,
  withheldLine,
} from "../ui/src/choices.ts";
import { signInsOf } from "../ui/src/suites.ts";
import type { Account, ServiceEntry, SuiteRow } from "../ui/src/suites.ts";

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

test("an account with one service on gets one button for all the others", () => {
  const suite = google([account()]);
  const row = rowOf(suite);
  const missing = missingFrom(suite, row);
  assert.equal(addLabel(missing), "Add all 3 services");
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
  assert.equal(addLabel(missingFrom(suite, row)), "Add Google Drive");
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

test("a service that is not in the list now stays left out", () => {
  const suite = google([account({ left_out: ["google-admin", "stopped"] })]);
  const row = rowOf(suite);
  assert.deepEqual(
    chosenInput(suite, new Set(["google-drive"]), {}, row)?.left_out,
    ["google-admin", "google-photos", "stopped"]
  );
});

test("what the provider withheld is said with what to do, and stays offered", () => {
  const suite = google([
    account({ withheld: ["google-admin", "google-drive"] }),
  ]);
  const row = rowOf(suite);
  assert.equal(
    withheldLine(suite, row),
    "Google Admin and Google Drive were not connected at the last sign-in, so they are off. To add them, tick them under Choose services in this account's menu, then tick every box on Google's page. You can also leave them out there."
  );
  assert.equal(missingFrom(suite, row).length, 3);
  // Nothing can be turned on now, so the menu it would point to is not there.
  assert.equal(
    withheldLine(suite, { ...row, turnOn: [] }),
    "Google Admin and Google Drive were not connected at the last sign-in, so they are off."
  );
  const none = google([account()]);
  assert.equal(withheldLine(none, rowOf(none)), undefined);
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
  assert.equal(withheldLine(...withheld), undefined);
  assert.match(cannotLine(...withheld) ?? "", /^Google Admin can't be used/u);
  const left = drawn({ left_out: ["google-admin"] });
  assert.equal(cannotLine(...left), undefined);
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
  assert.deepEqual(without(asked, likely), {
    account: "work",
    left_out: ["google-photos", "google-admin"],
    service: "google-drive",
    services: ["google-drive"],
  });
  // Nothing would be left to ask for.
  assert.equal(
    without({ ...asked, services: ["google-admin"] }, likely),
    undefined
  );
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

test("a known limit is said once for the services that are on, and not for the others", () => {
  const limit = "It may be refused beside others";
  const services = SERVICES.map((each) =>
    each.id === "gmail" ? each : { ...each, known_limit: limit }
  );
  const suite = google(
    [account({ services: ["gmail", "google-drive", "google-photos"] })],
    services
  );
  assert.deepEqual(limitLines(suite, rowOf(suite)), [
    `Google Drive and Google Photos may not work yet. ${limit}.`,
  ]);
  const none = google([account()], services);
  assert.deepEqual(limitLines(none, rowOf(none)), []);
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
