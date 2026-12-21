# service-logos

The logo of each service a worker of this repository offers, by its service id (`todoist`, `google-drive`, `zoho-people`), for any page that shows services: a page in iii's console or one outside it. It also has the marks a service declared to Connect may wear (`cloudflare`, `tailscale`): a declared entry names one with `logo` (Connect's README, "Services whoever runs the engine declares").

```tsx
import { ServiceLogo } from "service-logos/react";

<ServiceLogo service="todoist" />;
<ServiceLogo decorative service="todoist" size={32} />; // beside the service's written name
<ServiceLogo name="Chat" service="some-worker-chat" src={iconDataUrl} />;
```

`ServiceLogo` needs no stylesheet. It picks the first available option below.

- **A bundled mark** always wins. For a mark with two variants, the component follows the console kit's `.dark` or `[data-theme="dark"]` ancestor, including changes while mounted. It defaults to light. On dark tiles, the light variant wins when it still has contrast. [Firecrawl](https://www.firecrawl.dev/brand) stays Heat orange (`#FA5D19`) on both themes. 1Password, Patreon, PlanetScale, [Vercel](https://vercel.com/geist/brands) and [X](https://about.x.com/en/who-we-are/brand-toolkit) switch from black to white. For a single variant, `vanishes` switches to text colour when every fill has less than 1.5:1 contrast against near-black or white. A contrasting detail on a coloured field, such as YouTube's white triangle, keeps its colour.
- **A supplied PNG** fills the tile when there is no bundled mark. Pass the engine's re-encoded icon as `src`. Only `data:image/png;base64,…` URLs of at most 131,072 characters including the prefix are accepted. A missing, oversized or broken image falls back to the letters, even if it failed before React hydrated the page.
- **A monogram** shows the service's initials in a rounded square in the text colour. AWS and SBB keep their acronyms.
- **Name:** the SVG takes its name from its `<title>`. A PNG's wrapper has the same accessible name and the image has empty alt text. Pass `decorative` when the name is written beside it, so a screen reader says it once. For an id this package does not know, pass `name`, the name the service registered under: the monogram and the title take it instead of the id's words (`<ServiceLogo name="Chat" service="some-worker-chat" />` shows CH).
- **Size:** 24 when left out. iii's console lint refuses icon sizes under 16. A monogram of one or two letters stays at the console's 11px floor from 24 up; one of three (AWS, SBB) from 32 up.

`logoOf(service, name?)` returns a monogram with `title` and `letters` or an icon with `title`, `hex` and `path`. An icon can also have a `viewBox` (default `0 0 24 24`), additional `layers` in paint order, `gradients`, a `clip` and a `dark` drawing. A gradient layer’s `hex` is its first stop. `ServiceLogo` centres the full drawing with `xMidYMid meet`, so a wide mark such as Cloudflare stays wide. An explicit `overflow="hidden"` on the source SVG clips the mark at the tile edge. Other marks keep visible edges. `serviceOf(service)` returns the longest known ID matching the whole ID or a hyphen-delimited prefix. For example, `google-maps-routes` uses `google-maps`.

## Sources and terms

The generator picks the first eligible mark in this order. Pages receive only the selected drawings in `src/icons.ts`. Neither the page nor a server contacts a logo library. The generator uses `@babel/parser` from the root manifest. It adds no new dependency in the repository.

Every page importing `ServiceLogo` ships all 41 marks. With React external, the component and its data take about 68 KB minified and 25 KB gzipped. That size is acceptable for now because any service can appear at runtime and all marks stay available offline.

1. [svgl](https://github.com/pheralb/svgl/tree/69f2cee92685f6e933ac7b1d9c9ba81c56568ca2) supplies 25 marks from 31 files. Its [MIT licence](vendor/svgl/LICENSE) is included in the generated file. Keep the notice when redistributing a bundle. [The catalogue](https://github.com/pheralb/svgl/blob/69f2cee92685f6e933ac7b1d9c9ba81c56568ca2/src/data/svgs.ts) gives product links and sometimes brand guidelines. These entries have no separate licence or redistribution notes. [The pin](vendor/svgl-pin.json) records the repository licence, redistribution decision, product URL and each available `brandUrl` (Firecrawl, Obsidian, Trello, Vercel, WhatsApp, X and YouTube). Missing or refused redistribution approval and non-MIT entries fail generation.
2. [Simple Icons](https://simpleicons.org) supplies the next 15 marks. The package is CC0-1.0, but individual icons can have other licences. The generator refuses any stated licence other than CC0-1.0. That excludes Anki (AGPL-3.0-only).
3. [gilbarbara/logos](https://github.com/gilbarbara/logos/blob/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/LICENSE.txt) supplies Exa. [Its CC0-1.0 pin](vendor/logos-pin.json) also includes Firecrawl, which svgl takes precedence over.

The marks belong to their owners. Repository licences grant no trademark rights. Use them to identify the service and follow each brand's guidelines.

The generator limits each vendored SVG, licence file, pin file and selected library path to 64 KiB. It checks each pin file against a separate SHA-256 digest, then verifies each vendored file against its Git blob ID. This catches edits to the product or brand URLs and swaps of both a file and its blob ID. The digests detect changes only while the digest list itself is trusted.

The svgl reader accepts a limited set of elements and attributes. Unsupported features stop generation with the file and offending name. Special conversions for existing artwork apply only to the exact source blobs they describe. The reader rejects active elements, event handlers, duplicate IDs, external URLs and missing or cyclic gradient references. Paints can refer only to gradients in the same file. A single local fill or stroke declaration can be read from a style attribute. No CSS or raw SVG markup reaches React.

Atlassian, Gmail, Google, Google Calendar, Drive, Meet, Sheets, Slides, Grafana, Obsidian and Trello retain their linear or radial gradients. Each rendered mark uses its own IDs for paints, inherited stops, clips and blurs. The generator converts opaque masks to clipping paths and recreates the soft highlights with fixed Gaussian blurs. It converts Meet's circle and Sheets' rounded rectangles to paths.

- svgl has AWS (`aws_light.svg`, `aws_dark.svg`) and LinkedIn (`linkedin.svg`). Both companies asked Simple Icons to remove their marks, so neither is bundled.
- Google Maps keeps Simple Icons because svgl's `googleMaps.svg` contains a script element.
- Obsidian uses `obsidian.svg` from svgl. It preserves the original shapes, gradients and colours, in keeping with [Obsidian’s guidelines](https://obsidian.md/brand) to leave the artwork unaltered. Obsidian asks commercial users to contact them.
- The [gilbarbara catalogue](https://github.com/gilbarbara/logos/blob/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/logos.json) names `lumalabs.ai`, a different product from Luma events. Apple Health and ChatGPT likewise do not borrow their vendors' logos.

The following sources do not grant permission to redistribute the marks in this package:

- [ASVZ](https://www.asvz.ch/59397-impressum) requires express consent for electronic reproduction of imagery.
- [Luma’s style guide](https://luma.com/style-guide/icons) includes the events service’s marks. Its [terms](https://luma.com/terms) prohibit standalone image reuse and require written permission outside supported uses of the service.
- [Migros’s media library](https://corporate.migros.ch/de/unsere-news/mediathek) offers logos for reporting. Its [legal notice](https://www.migros.ch/de/content/rechtliche-hinweise) says downloads grant no rights and public reproduction requires prior written consent.
- [SBB](https://digital.sbb.ch/de/foundation/brand/copyrights/) requires agreement with brand management and prohibits alterations. The [standalone signet](https://digital.sbb.ch/de/foundation/brand/logo/) requires approval even when the full logo will not fit.

## Connections coverage

Of the 83 IDs, 26 use svgl, 27 use an already bundled mark from Simple Icons or gilbarbara, and 30 have neither. The 26 svgl rows share 25 distinct marks because `youtube` and `youtube-manage` use the same file.

The table covers the services registered by workers, including the sample worker, all IDs in `src/services.ts` and installed workers with connection needs. The page uses the suite ID (or a declared logo ID) for the sign-in, the service ID for each enabled service and input, and the network service ID for each step row. The installed list uses the worker name. It omits a worker already shown in a step row, so `messages-bridges` appears there only when no network row is shown.

Luma has three separate sign-ins. “Luma” uses `luma-api`, “Luma account” uses `luma`, and “Luma calendar feed” uses `luma-feed`. All three resolve to the same entry. A product with its own entry, such as `google-admin`, keeps that entry even when only the parent brand has a mark.

The second column lists the bundled svgl files. Firecrawl uses its orange variant in both themes. The third lists the existing source even when svgl wins. Only **Neither** rows can use a supplied site icon, with letters as the final fallback.

| Service, suite or worker ID | Selected svgl file (light / dark) | Already bundled (fallback) | Neither |
| --- | --- | --- | --- |
| `anki` | — | — | Yes |
| `apple-health` | — | — | Yes |
| `asvz` | — | — | Yes |
| `atlassian` | `atlassian.svg` | Simple Icons | — |
| `audible` | — | Simple Icons | — |
| `audible-app` | — | Simple Icons | — |
| `aws` | — | — | Yes |
| `beeper` | — | — | Yes |
| `chatgpt` | — | — | Yes |
| `cloakbrowser` | — | — | Yes |
| `cloudflare` | `cloudflare.svg` | Simple Icons | — |
| `confluence` | — | Simple Icons | — |
| `dropout` | — | — | Yes |
| `exa` | — | gilbarbara | — |
| `firecrawl` | `firecrawl.svg` / `firecrawl-dark.svg` | gilbarbara | — |
| `gateway` | — | — | Yes |
| `gitlab` | `gitlab.svg` | Simple Icons | — |
| `gmail` | `gmail.svg` | Simple Icons | — |
| `google` | `google.svg` | Simple Icons | — |
| `google-admin` | — | — | Yes |
| `google-calendar` | `google-calendar.svg` | Simple Icons | — |
| `google-contacts` | — | — | Yes |
| `google-contacts-directory` | — | — | Yes |
| `google-docs` | — | Simple Icons | — |
| `google-drive` | `drive.svg` | Simple Icons | — |
| `google-forms` | — | Simple Icons | — |
| `google-health` | — | — | Yes |
| `google-health-cycle` | — | — | Yes |
| `google-health-heart-rhythm` | — | — | Yes |
| `google-health-location` | — | — | Yes |
| `google-health-mind` | — | — | Yes |
| `google-health-nutrition` | — | — | Yes |
| `google-health-profile` | — | — | Yes |
| `google-maps` | — | Simple Icons | — |
| `google-maps-air-quality` | — | Simple Icons | — |
| `google-maps-geocoding` | — | Simple Icons | — |
| `google-maps-places` | — | Simple Icons | — |
| `google-maps-routes` | — | Simple Icons | — |
| `google-maps-weather` | — | Simple Icons | — |
| `google-meet` | `google-meet.svg` | Simple Icons | — |
| `google-photos` | — | Simple Icons | — |
| `google-photos-library` | — | Simple Icons | — |
| `google-sheets` | `google-sheets.svg` | Simple Icons | — |
| `google-slides` | `google-slides.svg` | Simple Icons | — |
| `grafana` | `grafana.svg` | Simple Icons | — |
| `home-assistant` | `home-assistant.svg` | Simple Icons | — |
| `jira` | — | Simple Icons | — |
| `jira-service-management` | — | — | Yes |
| `linkedin` | — | — | Yes |
| `luma` | — | — | Yes |
| `luma-api` | — | — | Yes |
| `luma-feed` | — | — | Yes |
| `messages-beeper` | — | — | Yes |
| `messages-bridges` | — | — | Yes |
| `messages-bridges-twitter` | `x.svg` / `x_dark.svg` | Simple Icons | — |
| `messages-bridges-whatsapp` | `whatsapp-icon.svg` | Simple Icons | — |
| `migros` | — | — | Yes |
| `miro` | — | Simple Icons | — |
| `nebula` | — | Simple Icons | — |
| `npm` | — | Simple Icons | — |
| `obsidian` | `obsidian.svg` | Simple Icons | — |
| `onepassword` | `1password-light.svg` / `1password-dark.svg` | Simple Icons | — |
| `patreon` | `patreon.svg` / `patreon_dark.svg` | Simple Icons | — |
| `planetscale` | `planetscale.svg` / `planetscale_dark.svg` | Simple Icons | — |
| `plex` | — | Simple Icons | — |
| `plex-community` | — | Simple Icons | — |
| `plex-discover` | — | Simple Icons | — |
| `plex-metadata` | — | Simple Icons | — |
| `plex-tv` | — | Simple Icons | — |
| `sample-service` | — | — | Yes |
| `sbb` | — | — | Yes |
| `simplelogin` | — | Simple Icons | — |
| `spotify` | `spotify.svg` | Simple Icons | — |
| `tailscale` | — | Simple Icons | — |
| `todoist` | `todoist.svg` | Simple Icons | — |
| `trello` | `trello.svg` | Simple Icons | — |
| `twitch` | `twitch.svg` | Simple Icons | — |
| `vercel` | `vercel.svg` / `vercel_dark.svg` | Simple Icons | — |
| `withings` | — | — | Yes |
| `youtube` | `youtube.svg` | Simple Icons | — |
| `youtube-manage` | `youtube.svg` | Simple Icons | — |
| `zendesk` | — | Simple Icons | — |
| `zoho` | — | Simple Icons | — |
| `zoho-people` | — | — | Yes |

## Adding a service

Add the ID, title and any eligible icon slug to `src/services.ts`. For a vendored mark, verify the catalogue entry and terms at the pinned commit. Keep the original bytes from `static/library/` (svgl) or `logos/` (gilbarbara) with the blob IDs from the same Git tree. After verifying the files, URLs and terms against upstream, update the digest of the corresponding pin file in [pins.ts](scripts/pins.ts). Check any hand-converted geometry in [svg-structure.ts](scripts/svg-structure.ts) and [svgl.ts](scripts/svgl.ts) against the new source before updating its blob ID. Run `pnpm --filter service-logos generate`, compare the rendered mark with the original, update the table and run `pnpm --filter service-logos test`.
