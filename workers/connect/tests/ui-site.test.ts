import assert from "node:assert/strict";

import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import { nextStep } from "../ui/src/next-step.ts";
import { whyNotSite } from "../ui/src/site.ts";
import { suitesOf } from "../ui/src/suites.ts";

const gitlab = {
  name: "GitLab address",
  kind: "host",
  example: "gitlab.com",
} as const;
const aws = {
  name: "SSO Start URL host from Access keys in the AWS access portal",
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

test("AWS needs both the portal host and a region", () => {
  assert.match(
    whyNotSite(aws, "https://example.awsapps.com/start", "us-east-1")
      ?.message ?? "",
    /host name/u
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
    "Your Grafana's address",
    "Your Zendesk subdomain",
    "Home Assistant address (HTTPS)",
    "Beeper Desktop address",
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
