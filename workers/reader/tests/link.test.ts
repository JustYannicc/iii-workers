import assert from "node:assert/strict";
import { test } from "node:test";

import { parseLink, readingId, route, subjectOf } from "../src/link.ts";

const routed = (link: string, sites: readonly string[] = []) => {
  const url = parseLink(link);
  assert.ok(url !== undefined, `${link} is a link`);
  return route(url, sites);
};

await test("every spelling of a YouTube video is one read", () => {
  const links = [
    "https://www.youtube.com/watch?v=jNQXAC9IVRw&t=4s",
    // check-public: allow-next-line YouTube's own short address, one of the spellings under test
    "https://youtu.be/jNQXAC9IVRw",
    "https://m.youtube.com/shorts/jNQXAC9IVRw",
    "youtube.com/embed/jNQXAC9IVRw",
  ];
  const ids = links.map((link) => readingId(subjectOf(routed(link))));
  assert.deepEqual(new Set(ids).size, 1);
  assert.equal(routed(links[0] ?? "").way, "youtube");
});

await test("a YouTube channel or playlist is a page, not a video", () => {
  assert.equal(routed("https://www.youtube.com/@jawed").way, "web");
  assert.equal(routed("https://www.youtube.com/playlist?list=PL1").way, "web");
});

await test("posts on X and its mirrors are posts; other X pages are pages", () => {
  const post = routed("https://fxtwitter.com/jack/status/20?s=1");
  assert.deepEqual(post.way === "post" ? post.post : "", "20");
  assert.equal(routed("https://x.com/jack").way, "web");
});

await test("media is known by site, by file ending and by the mediaSites setting", () => {
  assert.equal(routed("https://vimeo.com/76979871").way, "media");
  assert.equal(routed("https://vimeo.com/about").way, "web");
  assert.equal(routed("https://example.org/talk.MP3").way, "media");
  assert.equal(routed("https://media.example.org/v/1").way, "web");
  assert.equal(
    routed("https://media.example.org/v/1", ["example.org"]).way,
    "media"
  );
});

await test("only web addresses are links", () => {
  assert.equal(parseLink("how do transformers work"), undefined);
  assert.equal(parseLink("node.js"), undefined);
  assert.equal(parseLink("mailto:a@example.org"), undefined);
  assert.equal(parseLink("file:///etc/passwd"), undefined);
  assert.equal(parseLink("www.example.org")?.href, "https://www.example.org/");
  assert.equal(
    parseLink("https://example.org/a#part")?.href,
    "https://example.org/a"
  );
});
