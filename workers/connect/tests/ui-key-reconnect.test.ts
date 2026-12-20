// A key's account is reconnected by pasting a key in its row, never by a sign-in: connect refuses
// every sign-in of a key service, so a button that started one would lead nowhere. Walked over
// every key service of the sample and over one like Exa, whose key says nobody's name.
import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import { reconnectPlace } from "../ui/src/look.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { Account, ServiceEntry } from "../ui/src/suites.ts";

const BASE = "https://engine.example.com:3111";

/** Like Exa: a key whose service says nobody's name, so its account keeps the name it was given. */
const exaLike: readonly ServiceEntry[] = [
  {
    accounts: ["new-df75b162"],
    id: "search",
    name: "Search",
    sign_in_url: `${BASE}/connect/start?service=search`,
    suite: "search",
    suite_name: "Search",
    takes: "key",
  },
  {
    accounts: [],
    id: "search-sets",
    name: "Search sets",
    sign_in_url: `${BASE}/connect/start?service=search-sets`,
    suite: "search",
    suite_name: "Search",
    takes: "key",
  },
];

const services = [...sample.services, ...exaLike];
const keySuites = [
  ...new Set(
    services.flatMap((service) =>
      service.takes === "key" ? [service.suite] : []
    )
  ),
];

/** Two accounts of a key suite: one that works, one that needs the person. */
const accountsOf = (suite: string): readonly Account[] =>
  (["connected", "needs_sign_in"] as const).map((status, index) => ({
    account: index === 0 ? "new-df75b162" : "work",
    connected_at: "2026-02-01T00:00:00Z",
    default: index === 0,
    // A key nobody's name came with: its identity is the name it was linked under.
    identity: {
      id: `unnamed-${index}`,
      name: index === 0 ? "new-df75b162" : "work",
    },
    labels: [],
    named: false,
    scopes: [],
    secret: `secret://KEY_${index}`,
    service: suite,
    // On its first service only, so another could be turned on.
    services: [suite],
    sign_in_url: `${BASE}/connect/start?service=${suite}`,
    status,
  }));

test("the walk covers the sample's key services and the one like Exa", () => {
  assert.deepEqual(keySuites, ["notes", "search"]);
});

test.each(keySuites)(
  "every account of %s offers its key form and never a sign-in, from its row or its menu",
  (id) => {
    const suite = suitesOf(services, accountsOf(id)).find(
      (each) => each.id === id
    );
    assert.ok(suite, `${id} has a row`);
    assert.equal(suite.accounts.length, 2);
    for (const row of suite.accounts) {
      const place = reconnectPlace(suite, row);
      // No sign-in: neither the row's Reconnect button nor the menu's.
      assert.equal(place.onRow, false, `${row.account}: no sign-in on its row`);
      assert.equal(
        place.inMenu,
        false,
        `${row.account}: no sign-in in its menu`
      );
      // The key form instead: Reconnect while it needs the person, Replace key while it works.
      assert.equal(place.byKey, row.needsPerson, `${row.account}: Reconnect`);
      assert.equal(
        place.replaceKey,
        !row.needsPerson,
        `${row.account}: Replace key`
      );
      // Turning another service on is a sign-in too; a new key turns the suite's services on.
      assert.deepEqual(row.turnOn, [], `${row.account}: no Turn on`);
    }
  }
);
