# service-logos

The logo of each service a worker of this repository offers, by its service id (`todoist`, `google-drive`, `zoho-people`), for any page that shows services: a page in iii's console or one outside it. It also has the marks of services a deployment declares to Connect (`cloudflare`, `github`, `notion`, `slack`), found by the service's id or by the `logo` its entry names (Connect's README, "Services whoever runs the engine declares"), of iii's own workers with a row on Connections (`judge-typesafe`, `mcp-client`), and of the models a page names (`claude`, `codex`, `grok`, `openai`, `xai`).

```tsx
import { ServiceLogo } from "service-logos/react";

<ServiceLogo service="todoist" />;
<ServiceLogo decorative service="todoist" size={32} />; // beside the service's written name
<ServiceLogo name="Chat" service="some-worker-chat" src={iconDataUrl} />;
```

`ServiceLogo` needs no stylesheet. It picks the first available option below.

- **A bundled mark** always wins. For a mark with two variants, the component follows the console kit's `.dark` or `[data-theme="dark"]` ancestor, including changes while mounted. It defaults to light. On dark tiles, the light variant wins when it still has contrast. [Firecrawl](https://www.firecrawl.dev/brand) stays Heat orange (`#FA5D19`) on both themes. 1Password, AWS, Patreon, PlanetScale, PostHog, [Vercel](https://vercel.com/geist/brands) and [X](https://about.x.com/en/who-we-are/brand-toolkit) switch their black to white. A mark with a single variant takes the text colour when every fill has less than 1.5:1 contrast against near-black or white (GitHub, Sentry, TypeSafe), unless its own colours stand apart, as Notion's black on white does. A contrasting detail on a coloured field, such as YouTube's white triangle, keeps its colour.
- **A supplied PNG** fills the tile when there is no bundled mark. Pass the engine's re-encoded icon as `src`. Only `data:image/png;base64,…` URLs of at most 131,072 characters including the prefix are accepted. A missing, oversized or broken image falls back to the plug, even if it failed before React hydrated the page.
- **A plug** in the text colour, drawn here, until there is an icon. Never the service's initials.
- **Name:** the SVG takes its name from its `<title>`. A PNG's wrapper has the same accessible name and the image has empty alt text. Pass `decorative` when the name is written beside it, so a screen reader says it once. For an id this package does not know, pass `name`, the name the service registered under: the title takes it instead of the id's words.
- **Size:** 24 when left out. iii's console lint refuses icon sizes under 16.

`logoOf(service, name?)` returns `kind: "none"` with a `title`, or `kind: "icon"` with `title`, `hex` and `path`. An icon can also have a `viewBox` (default `0 0 24 24`), additional `layers` in paint order, `gradients`, a `clip` and a `dark` drawing. A gradient layer’s `hex` is its first stop. `ServiceLogo` centres the full drawing with `xMidYMid meet`, so a wide mark such as Cloudflare stays wide. An explicit `overflow="hidden"` on the source SVG clips the mark at the tile edge. Other marks keep visible edges. `serviceOf(service)` returns the longest known ID matching the whole ID or a hyphen-delimited prefix. For example, `google-maps-routes` uses `google-maps`. An `exact` entry is for its own ID alone, so a new network of `messages-bridges` never wears the worker's icon.

An entry has an `icon` or a `site`, never both. `site` is the vendor's public HTTPS page. Connect fetches the vendor's site icon from it while it runs (Connect's README, "Site icons") and the page passes it as `src`. `pnpm check:worker` fails for a row of the Connections page with neither.

## Sources and terms

The generator picks the first eligible mark in this order. Pages receive only the selected drawings in `src/icons.ts`. Neither the page nor a server contacts a logo library. The generator uses `@babel/parser` from the root manifest. It adds no new dependency in the repository.

A page that shows one known service draws it with `Mark` from `service-logos/mark` and the data its worker looked up with `logoOf`, as the shared settings form does. A page that shows a few it knows from the start (AWS's header, the labs on the gateway's Models page) takes them by name from `service-logos/icons` (`iconAws`, `iconClaude`): its bundle then holds those and not the others. `Mark` and the plug (`service-logos/plug`) import no catalogue.

Every page importing `ServiceLogo` ships all 60 marks. With React external, the component and its data take about 91 KB minified and 33 KB gzipped. That size is acceptable for now because any service can appear at runtime and all marks stay available offline.

1. [svgl](https://github.com/pheralb/svgl/tree/69f2cee92685f6e933ac7b1d9c9ba81c56568ca2) supplies 41 marks from 49 files. Its [MIT licence](vendor/svgl/LICENSE) is included in the generated file. Keep the notice when redistributing a bundle. [The catalogue](https://github.com/pheralb/svgl/blob/69f2cee92685f6e933ac7b1d9c9ba81c56568ca2/src/data/svgs.ts) gives product links and sometimes brand guidelines. These entries have no separate licence or redistribution notes. [The pin](vendor/svgl-pin.json) records the repository licence, redistribution decision, product URL and each available `brandUrl` (such as Clerk, Firecrawl, GitHub, LinkedIn, OpenAI, PostHog, Sentry and YouTube). Missing or refused redistribution approval and non-MIT entries fail generation.
2. [Simple Icons](https://simpleicons.org) supplies the next 15 marks. The package is CC0-1.0, but individual icons can have other licences. The generator refuses any stated licence other than CC0-1.0. That excludes Anki (AGPL-3.0-only), whose icon comes from its site.
3. [gilbarbara/logos](https://github.com/gilbarbara/logos/blob/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/LICENSE.txt) supplies Exa. [Its CC0-1.0 pin](vendor/logos-pin.json) also includes Firecrawl, which svgl takes precedence over.
4. [scripts/own.ts](scripts/own.ts) draws the icons of this repository's own workers on Connections (Gateway, Messages Bridges) and the plug.

The marks belong to their owners. Repository licences grant no trademark rights. Use them to identify the service and follow each brand's guidelines.

The generator limits each vendored SVG, licence file, pin file and selected library path to 64 KiB. It checks each pin file against a separate SHA-256 digest, then verifies each vendored file against its Git blob ID. This catches edits to the product or brand URLs and swaps of both a file and its blob ID. The digests detect changes only while the digest list itself is trusted.

The svgl reader accepts a limited set of elements and attributes. Unsupported features stop generation with the file and offending name. Special conversions for existing artwork apply only to the exact source blobs they describe. The reader rejects active elements, event handlers, duplicate IDs, external URLs and missing or cyclic gradient references. Paints can refer only to gradients in the same file. A single local fill or stroke declaration can be read from a style attribute. No CSS or raw SVG markup reaches React.

Atlassian, Gmail, Google, Google Calendar, Drive, Meet, Sheets, Slides, Grafana, Obsidian, Telegram and Trello retain their linear or radial gradients. Each rendered mark uses its own IDs for paints, inherited stops, clips and blurs. The generator converts opaque masks to clipping paths and recreates the soft highlights with fixed Gaussian blurs. It converts Meet's circle and Sheets' rounded rectangles to paths.

- AWS and LinkedIn come from svgl. Both asked Simple Icons to remove their marks. Here each only names the service a person connects, which is what a trademark is for, unaltered and never as this project's own.
- Only the light file is pinned for a mark in one dark colour, which takes the text colour (GitHub, MCP, OpenAI, TypeSafe), and for one whose light file shows on both themes (Clerk, WorkOS). svgl has PostHog's dark drawing only in its wordmark, where the hedgehog is white. The generator paints it so.
- OpenAI's file has a wide empty margin. The generator crops it to the mark, so it is as large as the others.
- A product no source has a mark for wears its vendor's: Google's for Admin, Contacts and Health, Atlassian's for Jira Service Management.
- Zoho's mark in every source is a wide wordmark that cannot be read at 24 px. Zoho's own site icon can, so Zoho has a `site`.
- Google Maps keeps Simple Icons because svgl's `googleMaps.svg` contains a script element.
- Obsidian uses `obsidian.svg` from svgl. It preserves the original shapes, gradients and colours, in keeping with [Obsidian’s guidelines](https://obsidian.md/brand) to leave the artwork unaltered. Obsidian asks commercial users to contact them.
- The [gilbarbara catalogue](https://github.com/gilbarbara/logos/blob/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/logos.json) names `lumalabs.ai`, a different product from Luma events. Apple Health takes Apple's site icon, and ChatGPT OpenAI's mark. Neither has a row on Connections.

The following sources do not grant permission to redistribute the marks in this package, so none is committed here. Connect shows each vendor's site icon instead, fetched from the vendor by whoever runs the engine:

- [ASVZ](https://www.asvz.ch/59397-impressum) requires express consent for electronic reproduction of imagery.
- [Luma’s style guide](https://luma.com/style-guide/icons) includes the events service’s marks. Its [terms](https://luma.com/terms) prohibit standalone image reuse and require written permission outside supported uses of the service.
- [Migros’s media library](https://corporate.migros.ch/de/unsere-news/mediathek) offers logos for reporting. Its [legal notice](https://www.migros.ch/de/content/rechtliche-hinweise) says downloads grant no rights and public reproduction requires prior written consent.
- [SBB](https://digital.sbb.ch/de/foundation/brand/copyrights/) requires agreement with brand management and prohibits alterations. The [standalone signet](https://digital.sbb.ch/de/foundation/brand/logo/) requires approval even when the full logo will not fit.

## Connections coverage

Of the 104 IDs, 59 use svgl, 27 use a mark from Simple Icons or gilbarbara, 2 have an icon drawn here, 15 take the vendor's site icon while Connect runs and `sample-service` has none.

The table covers the services registered by workers, including the sample worker, all IDs in `src/services.ts` and installed workers with connection needs. The page uses the suite ID (or a declared logo ID) for the sign-in, the service ID for each enabled service and input, and the network service ID for each step row. The installed list uses the worker name. It omits a worker already shown in a step row, so `messages-bridges` appears there only when no network row is shown.

Luma has three separate sign-ins. “Luma” uses `luma-api`, “Luma account” uses `luma`, and “Luma calendar feed” uses `luma-feed`. All three resolve to the same entry.

The second column lists the bundled svgl files. Firecrawl uses its orange variant in both themes. The third lists the source the mark has, or would have without svgl. The fourth names the site its icon is fetched from when no mark is bundled.

| Service, suite or worker ID | Selected svgl file (light / dark) | Other source | Site icon from |
| --- | --- | --- | --- |
| `anki` | — | — | `ankiweb.net` |
| `apple-health` | — | — | `www.apple.com` |
| `asvz` | — | — | `www.asvz.ch` |
| `atlassian` | `atlassian.svg` | Simple Icons | — |
| `audible` | — | Simple Icons | — |
| `audible-app` | — | Simple Icons | — |
| `aws` | `aws_light.svg` / `aws_dark.svg` | — | — |
| `chatgpt` | `openai.svg` | — | — |
| `claude` | `claude-ai-icon.svg` | Simple Icons | — |
| `clerk` | `clerk-icon-light.svg` | Simple Icons | — |
| `cloakbrowser` | — | — | `cloakbrowser.dev` |
| `cloudflare` | `cloudflare.svg` | Simple Icons | — |
| `codex` | `openai.svg` | — | — |
| `confluence` | — | Simple Icons | — |
| `dropout` | — | — | `www.dropout.tv` |
| `exa` | — | gilbarbara | — |
| `firecrawl` | `firecrawl.svg` / `firecrawl-dark.svg` | gilbarbara | — |
| `gateway` | — | drawn here | — |
| `github` | `github_light.svg` | Simple Icons | — |
| `gitlab` | `gitlab.svg` | Simple Icons | — |
| `gmail` | `gmail.svg` | Simple Icons | — |
| `google` | `google.svg` | Simple Icons | — |
| `google-admin` | `google.svg` | Simple Icons | — |
| `google-calendar` | `google-calendar.svg` | Simple Icons | — |
| `google-cloud` | `google-cloud.svg` | Simple Icons | — |
| `google-cloud-create` | `google-cloud.svg` | Simple Icons | — |
| `google-cloud-enable` | `google-cloud.svg` | Simple Icons | — |
| `google-cloud-services` | `google-cloud.svg` | Simple Icons | — |
| `google-contacts` | `google.svg` | Simple Icons | — |
| `google-contacts-directory` | `google.svg` | Simple Icons | — |
| `google-docs` | — | Simple Icons | — |
| `google-drive` | `drive.svg` | Simple Icons | — |
| `google-forms` | — | Simple Icons | — |
| `google-health` | `google.svg` | Simple Icons | — |
| `google-health-cycle` | `google.svg` | Simple Icons | — |
| `google-health-heart-rhythm` | `google.svg` | Simple Icons | — |
| `google-health-location` | `google.svg` | Simple Icons | — |
| `google-health-mind` | `google.svg` | Simple Icons | — |
| `google-health-nutrition` | `google.svg` | Simple Icons | — |
| `google-health-profile` | `google.svg` | Simple Icons | — |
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
| `grok` | `grok-light.svg` / `grok-dark.svg` | — | — |
| `home-assistant` | `home-assistant.svg` | Simple Icons | — |
| `jira` | — | Simple Icons | — |
| `jira-service-management` | `atlassian.svg` | Simple Icons | — |
| `judge-typesafe` | `typesafe-ai-light.svg` | — | — |
| `kernel` | — | — | `www.kernel.sh` |
| `linkedin` | `linkedin.svg` | — | — |
| `luma` | — | — | `luma.com` |
| `luma-api` | — | — | `luma.com` |
| `luma-feed` | — | — | `luma.com` |
| `mcp-client` | `model-context-protocol-light.svg` | Simple Icons | — |
| `messages-bridges` | — | drawn here | — |
| `messages-bridges-signal` | — | Simple Icons | — |
| `messages-bridges-telegram` | `telegram.svg` | Simple Icons | — |
| `messages-bridges-twitter` | `x.svg` / `x_dark.svg` | Simple Icons | — |
| `messages-bridges-whatsapp` | `whatsapp-icon.svg` | Simple Icons | — |
| `migros` | — | — | `www.migros.ch` |
| `miro` | — | Simple Icons | — |
| `nebula` | — | Simple Icons | — |
| `notion` | `notion.svg` | Simple Icons | — |
| `npm` | — | Simple Icons | — |
| `obsidian` | `obsidian.svg` | Simple Icons | — |
| `onepassword` | `1password-light.svg` / `1password-dark.svg` | Simple Icons | — |
| `openai` | `openai.svg` | — | — |
| `patreon` | `patreon.svg` / `patreon_dark.svg` | Simple Icons | — |
| `planetscale` | `planetscale.svg` / `planetscale_dark.svg` | Simple Icons | — |
| `plex` | — | Simple Icons | — |
| `plex-community` | — | Simple Icons | — |
| `plex-discover` | — | Simple Icons | — |
| `plex-metadata` | — | Simple Icons | — |
| `plex-tv` | — | Simple Icons | — |
| `posthog` | `posthog.svg` | Simple Icons | — |
| `sample-service` | — | — | — |
| `sbb` | — | — | `digital.sbb.ch` |
| `sentry` | `sentry.svg` | Simple Icons | — |
| `simplelogin` | — | Simple Icons | — |
| `slack` | `slack.svg` | — | — |
| `spotify` | `spotify.svg` | Simple Icons | — |
| `tailscale` | — | Simple Icons | — |
| `todoist` | `todoist.svg` | Simple Icons | — |
| `trello` | `trello.svg` | Simple Icons | — |
| `twitch` | `twitch.svg` | Simple Icons | — |
| `vercel` | `vercel.svg` / `vercel_dark.svg` | Simple Icons | — |
| `withings` | — | — | `developer.withings.com` |
| `workos` | `workos.svg` | — | — |
| `xai` | `grok-light.svg` / `grok-dark.svg` | — | — |
| `youtube` | `youtube.svg` | Simple Icons | — |
| `youtube-manage` | `youtube.svg` | Simple Icons | — |
| `zendesk` | — | Simple Icons | — |
| `zoho` | — | — | `www.zoho.com` |
| `zoho-people` | — | — | `www.zoho.com` |

## Adding a service

Add the ID and title to `src/services.ts` with the slug of an eligible icon, looked for in the order above, or, when there is none, the vendor's public page as `site`. Check that the page offers an icon Connect can read: a PNG, JPEG or WebP it links to, or a favicon. A worker's own service may give `vendor_site` in its description instead. For a vendored mark, verify the catalogue entry and terms at the pinned commit. Keep the original bytes from `static/library/` (svgl) or `logos/` (gilbarbara) with the blob IDs from the same Git tree. After verifying the files, URLs and terms against upstream, update the digest of the corresponding pin file in [pins.ts](scripts/pins.ts). Check any hand-converted geometry in [svg-structure.ts](scripts/svg-structure.ts) and [svgl.ts](scripts/svgl.ts) against the new source before updating its blob ID. Run `pnpm --filter service-logos generate`, compare the rendered mark with the original, look at it at 24 px on black and on white, update the table and run `pnpm --filter service-logos test`.
