// The suite's description against what connect checks when a service registers, and at each
// data centre.
import assert from "node:assert/strict";

import { test } from "vitest";

import { identityRequest } from "../../../workers/connect/src/api.ts";
import { whyNot } from "../../../workers/connect/src/services.ts";
import { atSite, isSite } from "../../../workers/connect/src/sites.ts";
import { DATA_CENTRES, zoho } from "../src/index.ts";

const people = zoho({
  about: "Attendance, time logs and leave",
  check: { path: "/people/api/views" },
  host: "people",
  limits: "none",
  id: "zoho-people",
  name: "Zoho People",
  scopes: ["ZOHOPEOPLE.attendance.ALL"],
});

test("connect takes a Zoho product's description", () => {
  assert.equal(whyNot(people), undefined);
  // The row's name and the field's: no suite, and no list of addresses in a label.
  assert.equal(people.suite?.name, "Zoho People");
  assert.equal(people.site?.name, "Your Zoho data centre");
  assert.deepEqual(
    people.site.options?.map(({ value }) => value),
    DATA_CENTRES
  );
  assert.ok(
    people.site.options?.some(({ label }) => label === "Europe (zoho.eu)")
  );
  assert.equal(
    people.connecting?.app_from?.url,
    "https://api-console.zoho.com/"
  );
  assert.match(people.connecting?.site_from?.how ?? "", /zoho\.eu/u);
  assert.equal(people.auth.type, "oauth2");
  assert.equal(people.auth.client.type, "operator");
});

// https://help.zoho.com/portal/en/kb/accounts/manage-your-zoho-account/articles/data-center-for-zoho-account
// https://www.zoho.com/accounts/protocol/oauth/multi-dc.html
test("the account site selects the Accounts server and People host together", () => {
  assert.deepEqual(DATA_CENTRES.toSorted(), [
    "zoho.ae",
    "zoho.com",
    "zoho.com.au",
    "zoho.com.cn",
    "zoho.eu",
    "zoho.in",
    "zoho.jp",
    "zoho.sa",
    "zoho.sg",
    "zoho.uk",
    "zohocloud.ca",
  ]);
  for (const centre of DATA_CENTRES) {
    assert.equal(isSite(people, centre), true, centre);
    const { api, auth, identity } = atSite(people, centre);
    const accounts = `https://accounts.${centre}`;
    assert.equal(auth.type, "oauth2");
    assert.equal(auth.issuer, accounts);
    assert.equal(auth.authorization_endpoint, `${accounts}/oauth/v2/auth`);
    assert.equal(auth.token_endpoint, `${accounts}/oauth/v2/token`);
    assert.deepEqual(identity?.issuer, [`accounts.${centre}`, accounts]);
    assert.equal(identity?.confirm_url, `${accounts}/oauth/v2/userinfo`);
    assert.equal(api.base_url, `https://people.${centre}`);
  }
  // check-public: allow-next-line names that must be refused, nobody's machine
  for (const other of ["127.0.0.1", "localhost", "zoho", "intranet.local"]) {
    assert.equal(isSite(people, other), false, other);
  }
});

// https://www.zoho.com/accounts/protocol/oauth/sign-in-using-zoho.html
test("the suite identifies the account by subject and displays its email without a GET", () => {
  assert.equal(people.identity?.from, "id_token");
  assert.equal(people.identity?.id, "sub");
  assert.equal(people.identity?.name, "email");
  assert.equal(identityRequest(people), undefined);
  assert.equal(people.auth.type, "oauth2");
  assert.deepEqual(people.auth.scopes, [
    "openid",
    "email",
    "ZOHOPEOPLE.attendance.ALL",
  ]);
});
