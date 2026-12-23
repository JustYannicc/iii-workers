import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import { nextStep } from "../ui/src/next-step.ts";
import { keyPageAt, siteGiven, whyNotSite } from "../ui/src/site.ts";
import { suitesOf } from "../ui/src/suites.ts";

const gitlab = {
  name: "GitLab address",
  kind: "host",
  example: "gitlab.com",
} as const;
const aws = {
  name: "SSO Start URL from Access keys in the AWS access portal",
  kind: "host",
  example: "example.awsapps.com",
  region: "SSO Region from IAM Identity Center credentials",
} as const;

test("Connect accepts a host, not a link, local name, port or IP number", () => {
  for (const site of [
    "https://gitlab.com",
    "gitlab.com/path",
    "gitlab.com:443",
    "gitlab",
    "git..example.com",
    "git.localhost",
    "127.0.0.1",
    "0x7f.1",
    "[::1]",
  ]) {
    const problem = whyNotSite(gitlab, site, "");
    assert.equal(problem?.field, "site", site);
    assert.match(problem.message, /host name.*gitlab\.com/u, site);
  }
  assert.equal(whyNotSite(gitlab, "git-lab.example.com", ""), null);
  // check-public: allow-next-line a made-up tailnet, nobody's machine
  assert.equal(whyNotSite(gitlab, "git.tail1234.ts.net:8443", ""), null);
});

test("Zendesk asks for one part of the host name before sign-in", () => {
  const asks = suitesOf(sample.services, []).find(
    (row) => row.id === "zendesk"
  )?.asksSite;
  assert.ok(asks);
  for (const site of [
    "team.zendesk.com",
    "https://team.zendesk.com",
    "-team",
    "team-",
    "a".repeat(64),
  ]) {
    assert.match(
      whyNotSite(asks, site, "")?.message ?? "",
      /subdomain.*your-company/u,
      site
    );
  }
  assert.equal(whyNotSite(asks, "our-team", ""), null);
});

test("AWS takes the portal's start URL as pasted, and a region unless the URL names one", () => {
  for (const site of [
    "https://d-0123456789.awsapps.com/start",
    "https://d-0123456789.awsapps.com/start/#/",
    "d-0123456789.awsapps.com",
  ]) {
    assert.equal(whyNotSite(aws, site, "us-east-1"), null, site);
  }
  for (const site of [
    "http://d-0123456789.awsapps.com/start",
    "https://d-0123456789.awsapps.com/other",
    "https://127.0.0.1/start",
    "https://example.com/start",
    "https://d-0123456789.awsapps.com:443/start",
  ]) {
    const problem = whyNotSite(aws, site, "us-east-1");
    assert.equal(problem?.field, "site", site);
    assert.match(problem.message, /start URL/u, site);
  }
  // A synthetic dual-stack portal, its address built from its parts.
  const dual = `https://${["ssoins-1234567890abcdef", "portal", "eu-west-1", "app", "aws"].join(".")}`;
  assert.equal(whyNotSite(aws, dual, ""), null);
  assert.equal(whyNotSite(aws, dual, "eu-west-1"), null);
  assert.match(
    whyNotSite(aws, dual, "us-east-1")?.message ?? "",
    /is in eu-west-1/u
  );
  for (const region of ["", "us east 1", "moon-1", "us-east-1.example.com"]) {
    const problem = whyNotSite(aws, aws.example, region);
    assert.equal(problem?.field, "region");
    assert.match(problem.message, /region/iu);
  }
  assert.equal(whyNotSite(aws, aws.example, "us-gov-west-1"), null);
});

test("the sign-in and key prompts read naturally for every site label", () => {
  const notes = suitesOf(sample.services, []).find((row) => row.id === "notes");
  assert.ok(notes);
  const names = new Set([
    ...sample.services.flatMap(({ site }) =>
      site === undefined ? [] : [site]
    ),
    aws.name,
    gitlab.name,
    "Your Grafana address",
    "Your Zendesk subdomain",
    "Home Assistant address (HTTPS)",
  ]);
  for (const name of names) {
    const label = name.startsWith("Your ")
      ? `your ${name.slice(5)}`
      : `the ${name}`;
    assert.equal(whyNotSite({ name }, "", "")?.message, `Give ${label}.`);
    assert.equal(
      nextStep({ ...notes, keyHere: { service: notes.id, site: name } }),
      `No key linked yet. Give ${label} and the Notes key.`
    );
  }
});

test("the key's page is on the address that was typed or pasted, and nowhere until it is one", () => {
  const from = { how: "Make one.", url: "https://{site}/keys?name=iii" };
  const first = {
    how: "Give the address first. The link to make the key then appears here.",
  };
  for (const site of [
    " GitLab.com ",
    "https://gitlab.com/dashboard/projects",
  ]) {
    assert.deepEqual(keyPageAt(from, site), {
      how: "Make one.",
      url: "https://gitlab.com/keys?name=iii",
    });
  }
  for (const site of [
    "",
    "gitlab",
    "me@gitlab",
    "gitlab.com:444",
    "127.0.0.1",
    "ftp://gitlab.com",
    "gitlab.com?x=y.example.com",
  ]) {
    assert.deepEqual(keyPageAt(from, site), first, site);
  }
  const fixed = { url: "https://example.com/keys" };
  assert.equal(keyPageAt(fixed, "gitlab.com"), fixed);
  // Cut to its host only where the key's page is on it: elsewhere connect judges what was given.
  const pasted = "https://tools.example.com/grafana/";
  assert.equal(siteGiven(from, pasted), "tools.example.com");
  assert.equal(siteGiven(fixed, pasted), pasted);
});

test("two accounts of one name at two addresses are told apart, each with its own", () => {
  const notes = sample.services.find(({ id }) => id === "notes");
  const [account] = sample.accounts;
  assert.ok(notes && account);
  const forge = {
    ...notes,
    id: "forge",
    name: "Forge",
    site: "Forge address",
    suite: "forge",
    suite_name: "Forge",
  };
  const at = (name: string, site: string) => ({
    ...account,
    account: name,
    identity: { id: "7", name: "ada" },
    service: "forge",
    services: ["forge"],
    site,
  });
  const [row] = suitesOf(
    [forge],
    [at("ada", "forge.example.com"), at("ada-2", "code.example.org")]
  );
  assert.deepEqual(
    row?.accounts.map(({ details, keySite }) => ({ details, keySite })),
    ["forge.example.com", "code.example.org"].map((site) => ({
      details: [{ label: "Forge address", value: site }],
      keySite: site,
    }))
  );
});
