// The registered description is the only starting point. No account, sign-in or API request.
import { isIP } from "node:net";

import { Effect, Option, Schema } from "effect";
import { Parser } from "htmlparser2";
import { call, defineFunction, EvlogLogger } from "iii-effect";
import { logoOf, serviceOf } from "service-logos";

import { publicAddress } from "./addresses.ts";
import type { Service } from "./contracts.ts";
import type { Settings } from "./settings.ts";
import { raster, thumbnail } from "./site-icon-image.ts";
import { declaresPublicOnly, webIsRestricted } from "./site-icon-policy.ts";

/** A public https address on the usual port, without credentials: the only kind an icon is asked at. */
export const address = (value: string | undefined, base?: URL) => {
  if (
    value === undefined ||
    value.trim() === "" ||
    value.length > 2048 ||
    /[{}]/u.test(value)
  ) {
    return;
  }
  const url = URL.parse(value, base?.href);
  if (
    !url ||
    url.port !== "" ||
    url.hostname.startsWith("[") ||
    isIP(url.hostname) !== 0 ||
    !publicAddress(url.href, false)
  ) {
    return;
  }
  url.hash = "";
  return url;
};

/** The page service-logos names for an id it has no mark for, whatever kind of row the id is. */
export const cataloguePage = (id: string) =>
  logoOf(id).kind === "icon" ? undefined : address(serviceOf(id)?.site);

/** A service's own page first, then service-logos', then the origin its description leads to. */
export const vendorPage = ({ id, vendor_site, connecting, api }: Service) => {
  if (vendor_site !== undefined) {
    return address(vendor_site);
  }
  const known = cataloguePage(id);
  if (known !== undefined) {
    return known;
  }
  const from = connecting?.key_from?.url ?? connecting?.app_from?.url;
  const site = address(from ?? api.base_url);
  if (!site) {
    return;
  }
  if (from === undefined) {
    site.hostname = site.hostname.replace(/^(?:api|mcp)\./u, "");
  }
  return address(site.origin);
};

export const fetchIconPart = defineFunction({
  description:
    "Reads one public site page, manifest or image with the web worker's address guard.",
  id: "web::fetch",
  input: Schema.Struct({
    follow_redirects: Schema.Literal(false),
    max_bytes: Schema.Int,
    public_only: Schema.Literal(true),
    response_format: Schema.Literal("base64"),
    url: Schema.String,
  }),
  output: Schema.Union([
    Schema.Struct({
      ok: Schema.Literal(false),
      error: Schema.String,
      hop: Schema.optionalKey(Schema.Int),
    }),
    Schema.Struct({
      ok: Schema.Literal(true),
      public_only: Schema.optionalKey(Schema.Unknown),
      status: Schema.Int,
      body: Schema.String,
      bytes_truncated: Schema.Boolean,
      headers: Schema.Struct({ location: Schema.optionalKey(Schema.String) }),
    }),
  ]),
});

// Redirects consume the same budget as images. Never let a redirect downgrade to HTTP.
const reader = (limit: number) => {
  const seen = new Set<string>();
  let blocked = false;
  // A page may be cut at the limit: its icon links are in its head, before what was cut off.
  return Effect.fnUntraced(function* read(
    start: URL,
    max: number,
    kind: "page" | "file"
  ) {
    let url = address(start.href);
    while (url && seen.size < limit && !seen.has(url.href)) {
      if (blocked || !(yield* webIsRestricted)) {
        blocked = true;
        return null;
      }
      seen.add(url.href);
      const log = yield* EvlogLogger;
      log.set({ site_icon: { requests: seen.size } });
      const answer = yield* call(
        fetchIconPart,
        {
          follow_redirects: false,
          max_bytes: max,
          public_only: true,
          response_format: "base64",
          url: url.href,
        },
        { timeout: "35 seconds" }
      );
      if (!answer.ok) {
        blocked = true;
        if (answer.error === "not_public") {
          log.set({ site_icon: { skipped: "not_public", hop: answer.hop } });
        } else {
          log.set({ site_icon: { skipped: "web_fetch_failed" } });
        }
        return null;
      }
      if (answer.public_only !== true) {
        blocked = true;
        log.set({ site_icon: { skipped: "public_only_unconfirmed" } });
        return null;
      }
      if ([301, 302, 303, 307, 308].includes(answer.status)) {
        url = address(answer.headers.location, url);
      } else if (
        answer.status === 200 &&
        (kind === "page" || !answer.bytes_truncated) &&
        answer.body.length <= Math.ceil(max / 3) * 4
      ) {
        const bytes = Buffer.from(answer.body, "base64");
        if (bytes.length <= max && bytes.toString("base64") === answer.body) {
          return { bytes, url };
        }
        return null;
      } else {
        return null;
      }
    }
    return null;
  });
};

const links = (html: Buffer, base: URL, limit: number) => {
  const apple: URL[] = [];
  const icons: URL[] = [];
  let manifest: URL | undefined;
  const parser = new Parser({
    onopentag(tag, { href, rel }) {
      if (tag !== "link" || rel === undefined) {
        return;
      }
      const url = address(href, base);
      if (!url) {
        return;
      }
      const kinds = rel.toLowerCase().split(/\s+/u);
      if (kinds.includes("manifest")) {
        manifest ??= url;
      } else if (kinds.includes("apple-touch-icon") && apple.length < limit) {
        apple.push(url);
      } else if (kinds.includes("icon") && icons.length < limit) {
        icons.push(url);
      }
    },
  });
  parser.end(html.toString());
  return { apple, icons, manifest };
};

const manifestOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ icons: Schema.Array(Schema.Unknown) }))
);
const hasSource = Schema.is(Schema.Struct({ src: Schema.String }));

const sources = (bytes: Buffer, base: URL, limit: number) => {
  const manifest = manifestOf(bytes.toString());
  const urls: URL[] = [];
  if (Option.isSome(manifest)) {
    for (const icon of manifest.value.icons) {
      const url = hasSource(icon) ? address(icon.src, base) : undefined;
      if (url) {
        urls.push(url);
      }
      if (urls.length >= limit) {
        break;
      }
    }
  }
  return urls;
};

export const findIcon = Effect.fnUntraced(function* findIcon(
  site: URL,
  options: Settings
) {
  if (!(yield* declaresPublicOnly)) {
    return null;
  }
  const limit = options.site_icon_requests;
  const read = reader(limit);
  const page = yield* read(site, options.site_icon_html_bytes, "page");
  const base = page?.url ?? site;
  const candidates: URL[] = [];
  if (page) {
    const { apple, icons, manifest } = links(page.bytes, base, limit);
    if (manifest) {
      const file = yield* read(
        manifest,
        options.site_icon_manifest_bytes,
        "file"
      );
      if (file) {
        candidates.push(...sources(file.bytes, file.url, limit));
      }
    }
    candidates.push(...apple, ...icons);
  }
  candidates.push(new URL("/favicon.ico", base));
  for (const candidate of candidates) {
    const answer = yield* read(
      candidate,
      options.site_icon_image_bytes,
      "file"
    );
    const image =
      answer && raster(answer.bytes, candidate.pathname === "/favicon.ico");
    if (image) {
      const png = yield* thumbnail(image).pipe(
        Effect.catchCause(() =>
          Effect.logWarning("Could not resize a site icon candidate").pipe(
            Effect.as(null)
          )
        )
      );
      if (png !== null) {
        return png;
      }
    }
  }
  return null;
});
