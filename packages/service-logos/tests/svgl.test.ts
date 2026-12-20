import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { pinnedText } from "../scripts/blob.ts";
import { installedIcons } from "../scripts/render.ts";
import { readSvg } from "../scripts/svg.ts";
import { notice, svglIcon, svglIcons } from "../scripts/svgl.ts";
import { SERVICES, logoOf, serviceOf } from "../src/index.ts";
import { ServiceLogo } from "../src/react.tsx";
import secondary from "../vendor/logos-pin.json" with { type: "json" };
import pin from "../vendor/svgl-pin.json" with { type: "json" };

test("all svgl files, their variants and the MIT notice match the pin", () => {
  assert.equal(pin.repository, "pheralb/svgl");
  assert.match(pin.commit, /^[a-f0-9]{40}$/u);
  const files = Object.values(pin.marks).flatMap((mark) =>
    "dark" in mark ? [mark.light.file, mark.dark.file] : [mark.light.file]
  );
  assert.deepEqual(
    readdirSync(new URL("../vendor/svgl/", import.meta.url)).toSorted(),
    ["LICENSE", ...files].toSorted()
  );
  assert.throws(
    () =>
      pinnedText("svgl", {
        ...pin.marks.google.light,
        blob: pin.marks.gmail.light.blob,
      }),
    /differs from pinned blob/u
  );
  const generated = readFileSync(
    new URL("../src/icons.ts", import.meta.url),
    "utf-8"
  );
  assert.ok(generated.includes(notice.trim()));
  const icons = svglIcons();
  assert.deepEqual(
    icons.filter((icon) => "dark" in icon).map((icon) => icon.slug),
    ["1password", "firecrawl", "patreon", "planetscale", "vercel", "x"]
  );
  for (const icon of icons) {
    assert.equal(icon.license.type, "MIT");
    assert.equal(icon.collection, "svgl");
    assert.ok(icon.path.length > 0);
    if ("dark" in icon) {
      assert.notEqual(icon.hex, icon.dark.hex);
    }
  }
});

test("svgl refuses unapproved terms and excluded brands", () => {
  const mark = pin.marks.google;
  assert.throws(
    () => svglIcon("google", { ...mark, redistribution: "forbidden" }),
    /Refused svgl terms/u
  );
  assert.throws(
    () => svglIcon("google", { ...mark, license: "AGPL-3.0-only" }),
    /Refused svgl terms/u
  );
  for (const slug of ["aws", "linkedin"]) {
    assert.throws(() => svglIcon(slug, mark), /Refused svgl terms/u);
    assert.equal(logoOf(slug).kind, "monogram");
  }
});

test("svgl wins over both older sets and the remaining sources still supply marks", () => {
  const icons = installedIcons();
  assert.equal(icons.get("gitlab")?.collection, "svgl");
  assert.equal(icons.get("firecrawl")?.collection, "svgl");
  assert.equal(icons.get("exa")?.license?.type, "CC0-1.0");
  assert.equal(icons.get("googlemaps")?.collection, undefined);
  assert.equal(logoOf("google-maps-places").kind, "icon");
  assert.equal(logoOf("luma-api").kind, "monogram");
});

test("refuse active SVG, external references and non-path content in path data", () => {
  for (const unsafe of [
    "<script/>",
    "<foreignObject/>",
    '<path d="M0 0Z" onclick="alert(1)"/>',
    '<path d="M0 0Z" style="fill:url(#a)"/>',
    '<path d="M0 0Z" fill="url(https://example.org/a)"/>',
    '<path d="M0 0Z" xlink:href="https://example.org/a"/>',
    '<path d="M0 0Z" href="data:text/plain,hello"/>',
    '<path d="url(#paint)"/>',
    "<path d={run()}/>",
  ]) {
    assert.throws(
      () => readSvg(`<svg viewBox="0 0 24 24">${unsafe}</svg>`),
      /SVG/u,
      unsafe
    );
  }
});

test("single-variant marks keep contrasting details without embedding the source SVG", () => {
  const youtube = renderToStaticMarkup(
    createElement(ServiceLogo, { service: "youtube" })
  );
  assert.match(youtube, /fill="#FF0000"/u);
  assert.match(youtube, /fill="#FFFFFF"/u);
  for (const service of [
    "google",
    "google-drive",
    "google-calendar",
    "google-meet",
    "google-sheets",
    "google-slides",
    "gmail",
    "todoist",
    "onepassword",
    "vercel",
  ]) {
    const html = renderToStaticMarkup(createElement(ServiceLogo, { service }));
    assert.match(html, /<path d="[Mm]/u, service);
    assert.doesNotMatch(
      html,
      /<mask|<script|<foreignObject|<image|style=|https?:/u,
      service
    );
  }
});

test("the Connections table matches the selected files and fallback for every listed ID", () => {
  const rows = readFileSync(new URL("../README.md", import.meta.url), "utf-8")
    .split("\n")
    .filter((line) => /^\|\s*`/u.test(line));
  const listed = new Set<string>();
  const files = new Map<string, string>();
  for (const [slug, mark] of Object.entries(pin.marks)) {
    const variants =
      "dark" in mark ? [mark.light.file, mark.dark.file] : [mark.light.file];
    files.set(slug, variants.join(" / "));
  }
  const gilbarbara = new Set(
    Object.values(secondary.files).map(({ slug }) => slug)
  );
  for (const row of rows) {
    const [, id, svgl, bundled, neither] = row
      .replaceAll("`", "")
      .split("|")
      .map((cell) => cell.trim());
    assert.ok(id !== undefined && id.length > 0);
    assert.ok(!listed.has(id), id);
    listed.add(id);
    const slug = serviceOf(id)?.icon;
    assert.equal(svgl, files.get(slug ?? "") ?? "—", id);
    if (slug === undefined) {
      assert.equal(bundled, "—", id);
    } else {
      assert.equal(
        bundled,
        gilbarbara.has(slug) ? "gilbarbara" : "Simple Icons",
        id
      );
    }
    assert.equal(neither, logoOf(id).kind === "monogram" ? "Yes" : "—", id);
  }
  for (const id of Object.keys(SERVICES)) {
    assert.ok(listed.has(id), id);
  }
});
