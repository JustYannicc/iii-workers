// What a change takes, and nothing else: a field it does not know is refused by its name, so that no call
// does less than its caller thinks. No engine and no LinkedIn.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { droppedByWrites } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

const audience = "everyone who can see the LinkedIn profile";
const profile = "https://www.linkedin.com/in/ada";
const post = "urn:li:activity:7";
const text = "Hello";
const start = { month: 5, year: 2020 };
const headline = { audience, headline: "Engineer" };

test("a write refuses a field it does not take, and says which", () => {
  assert.deepEqual(
    droppedByWrites({
      calls: {
        "linkedin::account::change": { what: "email" },
        "linkedin::comments::create": { post, text },
        "linkedin::connections::invite": { profile },
        "linkedin::endorsements::give": { profile, skill: "Rust" },
        "linkedin::follows::add": { profile },
        "linkedin::jobs::apply": { job: "7" },
        "linkedin::messages::send": { text, to: "Ada" },
        "linkedin::people::get": { profile },
        "linkedin::posts::create": { text },
        "linkedin::profile::education::add": {
          school: "ETH",
          share_with_network: false,
        },
        "linkedin::profile::education::edit": {
          audience,
          id: "12",
          school: "ETH",
        },
        "linkedin::profile::education::remove": {
          audience,
          id: "12",
          school: "ETH",
        },
        "linkedin::profile::experience::add": {
          company: "Example",
          end: "present",
          share_with_network: false,
          start,
          title: "Engineer",
        },
        "linkedin::profile::experience::edit": {
          audience,
          id: "12",
          title: "Engineer",
        },
        "linkedin::profile::experience::remove": {
          audience,
          id: "12",
          title: "Engineer",
        },
        "linkedin::profile::featured::add": {
          audience,
          item: { kind: "link", url: "https://example.com/a" },
        },
        "linkedin::profile::featured::remove": {
          audience,
          id: "12",
          title: "My talk",
        },
        "linkedin::profile::open-to-work::set": {
          open: true,
          visibility: "recruiters_only",
        },
        "linkedin::profile::photo::set": { image: "a.jpg", which: "photo" },
        "linkedin::profile::set-about": { about: text, audience },
        "linkedin::profile::set-headline": headline,
        "linkedin::profile::skills::add": { audience, name: "Rust" },
        "linkedin::profile::skills::remove": {
          audience,
          id: "12",
          name: "Rust",
        },
        "linkedin::reactions::add": { post },
      },
      exported: Object.values(contracts),
    }),
    []
  );
});

test("a preview refuses the same call its change does", () => {
  const preview = Schema.decodeUnknownSync(contracts.previewSetHeadline.input);
  assert.deepEqual(preview(headline), headline);
  assert.throws(
    () => preview({ ...headline, pronouns: "she" }),
    /it takes no field pronouns/u
  );
});
