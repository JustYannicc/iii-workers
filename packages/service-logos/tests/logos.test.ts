import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { installedIcons, render } from "../scripts/render.ts";
import type { SimpleIcon } from "../scripts/render.ts";
import { lettersOf, logoOf, serviceOf, vanishes } from "../src/index.ts";
import { ServiceLogo } from "../src/react.tsx";

const workers = path.join(import.meta.dirname, "../../../workers");

/** Every TypeScript file under `dir`, at any depth. */
const sources = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => path.join(entry.parentPath, entry.name));

/** A worker whose source defines or registers a service with Connect. */
const offersAService = (worker: string) => {
  try {
    return sources(path.join(workers, worker, "src")).some((file) =>
      /\bdefineService\(|\bcall\(registerService\b/u.test(
        readFileSync(file, "utf-8")
      )
    );
  } catch {
    return false;
  }
};

// Workers whose service Connect knows by another id; connect hosts the kit, and sample-service is
// the template.
const SERVICE_ID = new Map([["messages-beeper", "beeper"]]);
const NOT_A_SERVICE = new Set(["connect", "sample-service"]);

test("src/icons.ts is what the pinned sources render for src/services.ts", () => {
  assert.equal(
    readFileSync(new URL("../src/icons.ts", import.meta.url), "utf-8"),
    render(installedIcons(), manifest.devDependencies["simple-icons"])
  );
});

test("every worker that offers a service has a logo entry", () => {
  const offering = readdirSync(workers).filter(
    (worker) => !NOT_A_SERVICE.has(worker) && offersAService(worker)
  );
  // The scan reaches subfolders (migros) and services registered by hand (aws).
  assert.ok(offering.includes("migros") && offering.includes("aws"));
  const missing = offering
    .map((worker) => SERVICE_ID.get(worker) ?? worker)
    .filter((id) => serviceOf(id) === undefined);
  assert.deepEqual(missing, []);
});

test("a more specific id Connect uses takes the entry it starts with", () => {
  for (const [id, title] of [
    ["luma-api", "Luma"],
    ["plex-tv", "Plex"],
    ["audible-app", "Audible"],
    ["youtube-manage", "YouTube"],
    ["google-maps-routes", "Google Maps"],
    ["google-photos-library", "Google Photos"],
    ["google-health-heart-rhythm", "Google Health"],
  ] as const) {
    assert.equal(logoOf(id).title, title, id);
  }
});

test("a service with a mark draws it; one without, and an unknown id, get a monogram", () => {
  assert.equal(logoOf("todoist").kind, "icon");
  assert.deepEqual(logoOf("anki"), {
    kind: "monogram",
    letters: "AN",
    title: "Anki",
  });
  assert.equal(logoOf("apple-health").kind, "monogram");
  assert.deepEqual(logoOf("acme-mail"), {
    kind: "monogram",
    letters: "AM",
    title: "Acme Mail",
  });
  assert.equal(serviceOf("constructor"), undefined);
});

test("a monogram takes the first letters of the first two words, or the first two of one", () => {
  assert.equal(lettersOf("Google Drive"), "GD");
  assert.equal(lettersOf("Anki"), "AN");
  assert.equal(lettersOf("x"), "X");
  // By character, not by UTF-16 unit: an emoji stays whole.
  assert.equal(lettersOf("😀 x"), "😀X");
  // An acronym keeps its letters, which its initials would misread.
  assert.deepEqual(logoOf("aws"), {
    kind: "monogram",
    letters: "AWS",
    title: "AWS",
  });
  assert.equal(logoOf("").title, "Unknown service");
});

test("an oversized library path stops generation before bundling", () => {
  const icons = new Map(installedIcons());
  icons.set("todoist", {
    slug: "todoist",
    title: "Todoist",
    hex: "000000",
    path: `M0 0${"L1 1".repeat(16_384)}`,
  });
  assert.throws(() => render(icons, "test"), /todoist.*65536/u);
});

test("an icon whose data names a licence other than CC0-1.0 is refused", () => {
  const agpl: SimpleIcon = {
    hex: "80C2EE",
    license: { type: "AGPL-3.0-only" },
    path: "M0 0h24v24H0z",
    slug: "todoist",
    title: "Todoist",
  };
  assert.throws(
    () => render(new Map([...installedIcons(), ["todoist", agpl]]), "test"),
    /under AGPL-3\.0-only/u
  );
});

test("a mark that would vanish on a light or dark page is drawn in the text colour", () => {
  assert.equal(vanishes("000000"), true);
  assert.equal(vanishes("181717"), true);
  assert.equal(vanishes("FFFFFF"), true);
  assert.equal(vanishes("FFFFFF", "dark"), false);
  assert.equal(vanishes("E44332"), false);
  assert.equal(vanishes("0052CC"), false);
  assert.match(
    renderToStaticMarkup(ServiceLogo({ service: "tailscale" })),
    /fill="currentColor"/u
  );
  const todoist = renderToStaticMarkup(
    ServiceLogo({ service: "todoist", size: 32 })
  );
  assert.match(todoist, /fill="#E44332"/u);
  assert.match(todoist, /width="32"/u);
  assert.match(todoist, /role="img"/u);
  assert.match(todoist, /<title>Todoist<\/title>/u);
  assert.doesNotMatch(todoist, /aria-label/u);
});

test("a decorative logo is hidden from screen readers and has no title; a monogram shows letters", () => {
  const beside = renderToStaticMarkup(
    ServiceLogo({ decorative: true, service: "todoist" })
  );
  assert.match(beside, /aria-hidden="true"/u);
  assert.doesNotMatch(beside, /<title>|role="img"/u);
  assert.match(
    renderToStaticMarkup(ServiceLogo({ service: "asvz" })),
    /font-size="11"[^>]*>AS<\/text>/u
  );
  // Counted by character: an emoji's two UTF-16 units are one letter.
  assert.match(
    renderToStaticMarkup(ServiceLogo({ service: "😀 x" })),
    /font-size="11"/u
  );
  assert.match(
    renderToStaticMarkup(ServiceLogo({ service: "sbb" })),
    /font-size="8.5"[^>]*>SBB<\/text>/u
  );
});

test("an id this package does not know takes the name it registered under, never the id's words", () => {
  assert.deepEqual(logoOf("some-worker-chat", "Chat"), {
    kind: "monogram",
    letters: "CH",
    title: "Chat",
  });
  assert.equal(logoOf("some-worker-chat", " ").title, "Some Worker Chat");
  // A known id keeps its own entry, whatever name is given.
  assert.equal(
    logoOf("messages-bridges-whatsapp", "Anything").title,
    "WhatsApp"
  );
  assert.equal(logoOf("messages-bridges-whatsapp").kind, "icon");
});

test("a declared row's marks are here: Cloudflare's and Tailscale's, and an id that starts with one wears it", () => {
  for (const [service, title] of [
    ["cloudflare", "Cloudflare"],
    ["cloudflare-dns", "Cloudflare"],
    ["tailscale", "Tailscale"],
  ] as const) {
    const logo = logoOf(service);
    assert.equal(logo.kind, "icon", service);
    assert.equal(logo.title, title, service);
  }
});
