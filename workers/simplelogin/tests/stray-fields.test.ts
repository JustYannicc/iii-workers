// What a write takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no SimpleLogin.
import assert from "node:assert/strict";

import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "simplelogin::account::api-key": {},
        "simplelogin::account::delete": {},
        "simplelogin::account::password": {},
        "simplelogin::account::two-factor": {},
        "simplelogin::account::upgrade": {},
        "simplelogin::aliases::create-custom": {
          prefix: "ada",
          suffix: ".x@example.com",
        },
        "simplelogin::aliases::create-random": {},
        "simplelogin::aliases::delete": {
          id: 1,
          email_now: "ada@example.com",
        },
        "simplelogin::aliases::for-site": {
          site: "example.com",
        },
        "simplelogin::aliases::import": {
          csv: "alias,note",
        },
        "simplelogin::aliases::set-enabled": {
          enabled: true,
          id: 1,
        },
        "simplelogin::aliases::update": {
          id: 1,
        },
        "simplelogin::contacts::create": {
          alias_id: 1,
          contact: "bo@example.com",
        },
        "simplelogin::contacts::delete": {
          id: 1,
          alias_id: 1,
          alias_now: "ada@example.com",
          contact_now: "bo@example.com",
        },
        "simplelogin::contacts::set-blocked": {
          blocked: true,
          id: 1,
        },
        "simplelogin::directories::create": {
          name: "Trip",
        },
        "simplelogin::domains::create": {
          domain: "example.com",
        },
        "simplelogin::domains::update": {
          id: 1,
        },
        "simplelogin::mailboxes::create": {
          email: "ada@example.com",
        },
        "simplelogin::mailboxes::delete": {
          aliases_now: 0,
          email_now: "ada@example.com",
          id: 1,
        },
        "simplelogin::mailboxes::set-pgp": {
          id: 1,
          public_key: "key",
        },
        "simplelogin::mailboxes::update": {
          default: true,
          email_now: "me@example.com",
          id: 1,
        },
        "simplelogin::notifications::read": {
          id: 1,
        },
        "simplelogin::on-account-removed": {},
        "simplelogin::settings::update": {},
      },
      exported: Object.values(contracts),
      takesMore: {
        "simplelogin::on-account-removed":
          "The engine puts fields of its own into what it hands an observer.",
      },
    }),
    []
  );
});
