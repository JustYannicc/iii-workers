// The suite's description against what connect checks when a service registers, and at each
// data centre.
import assert from "node:assert/strict";

import { test } from "vitest";

import { identityOf } from "../../../workers/connect/src/api.ts";
import { whyNot } from "../../../workers/connect/src/services.ts";
import { atSite, isSite } from "../../../workers/connect/src/sites.ts";
import { DATA_CENTRES, zoho } from "../src/index.ts";

const people = zoho({
  host: "people",
  id: "zoho-people",
  name: "Zoho People",
  scopes: ["ZOHOPEOPLE.attendance.ALL"],
});

test("connect takes a Zoho product's description", () => {
  assert.equal(whyNot(people), undefined);
  assert.equal(
    people.connecting?.app_from?.url,
    "https://api-console.zoho.com/"
  );
  assert.match(people.connecting?.site_from?.how ?? "", /zohocloud\.ca/u);
  assert.equal(people.auth.type, "oauth2");
  assert.equal(people.auth.client.type, "operator");
});

// https://help.zoho.com/portal/en/kb/accounts/manage-your-zoho-account/articles/data-center-for-zoho-account
// https://www.zoho.com/accounts/protocol/oauth/multi-dc.html
// https://www.zoho.com/accounts/protocol/oauth/use-access-token.html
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
    assert.equal(identity?.url, `${accounts}/oauth/user/info`);
    assert.equal(api.base_url, `https://people.${centre}`);
  }
  // check-public: allow-next-line names that must be refused, nobody's machine
  for (const other of ["127.0.0.1", "localhost", "zoho", "intranet.local"]) {
    assert.equal(isSite(people, other), false, other);
  }
});

// https://www.zoho.com/accounts/protocol/oauth/use-access-token.html documents only the request.
// A compatibility fixture for existing accounts, pending a documented response.
test("existing accounts use ZUID as the ID and Email for employee lookups", () => {
  const email = "person@example.com";
  assert.deepEqual(
    identityOf(people, { ZUID: 1234, Email: email, Display_Name: "Example" }),
    {
      id: "1234",
      name: email,
    }
  );
});

// https://www.zoho.com/people/api/forms-api/search-record.html returns matching employees.
// https://www.zoho.com/accounts/protocol/profiles-useractions-readoperations.html omits a stable ID.
test("neither an employee search nor a profile email identifies the signed-in account", () => {
  const email = "person@example.com";
  const employee = { EmailID: email, ZUID: "1234" };
  assert.equal(
    identityOf(people, { response: { result: [{ "42": [employee] }] } }),
    undefined
  );
  assert.equal(
    identityOf(people, { profile: { primary_email: email } }),
    undefined
  );
});
