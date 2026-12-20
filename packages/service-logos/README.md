# service-logos

The logo of each service a worker of this repository offers, by its service id (`todoist`, `google-drive`, `zoho-people`), for any page that shows services: a page in iii's console or one outside it. It also has the marks a service declared to Connect may wear (`cloudflare`, `tailscale`): a declared entry names one with `logo` (Connect's README, "Services whoever runs the engine declares").

```tsx
import { ServiceLogo } from "service-logos/react";

<ServiceLogo service="todoist" />;
<ServiceLogo decorative service="todoist" size={32} />; // beside the service's written name
<ServiceLogo name="Chat" service="some-worker-chat" src={iconDataUrl} />;
```

`ServiceLogo` needs no stylesheet. It picks the first available option below.

- **A bundled mark** always wins. For a mark with two variants, the component follows the console kit's `.dark` or `[data-theme="dark"]` ancestor, including changes while mounted. It defaults to light. For a single variant, `vanishes` switches to text colour when every fill has less than 1.5:1 contrast against near-black or white. A contrasting detail on a coloured field, such as YouTube's white triangle, keeps its colour.
- **A supplied PNG** fills the tile when there is no bundled mark. Pass the engine's re-encoded icon as `src`. Only `data:image/png;base64,…` URLs are accepted. A missing, rejected or broken image falls back to the letters.
- **A monogram** shows the service's initials in a rounded square in the text colour. AWS and SBB keep their acronyms.
- **Name:** the SVG takes its name from its `<title>`. A PNG's wrapper has the same accessible name and the image has empty alt text. Pass `decorative` when the name is written beside it, so a screen reader says it once. For an id this package does not know, pass `name`, the name the service registered under: the monogram and the title take it instead of the id's words (`<ServiceLogo name="Chat" service="some-worker-chat" />` shows CH).
- **Size:** 24 when left out. iii's console lint refuses icon sizes under 16. A monogram of one or two letters stays at the console's 11px floor from 24 up; one of three (AWS, SBB) from 32 up.

`logoOf(service, name?)` returns a monogram with `title` and `letters` or an icon with `title`, `hex` and `path`. An icon can also have a `viewBox` (default `0 0 24 24`), additional `layers` in paint order and a `dark` drawing. `serviceOf(service)` returns the longest known ID matching the whole ID or a hyphen-delimited prefix. For example, `google-maps-routes` uses `google-maps`.

## Sources and terms

The generator picks the first eligible mark in this order. Pages receive only the selected drawings in `src/icons.ts`. Neither the page nor a server contacts a logo library.

1. [svgl](https://github.com/pheralb/svgl/tree/69f2cee92685f6e933ac7b1d9c9ba81c56568ca2) supplies 24 marks from 30 files. Its [MIT licence](vendor/svgl/LICENSE) is included in the generated file. Keep the notice when redistributing a bundle. [The catalogue](https://github.com/pheralb/svgl/blob/69f2cee92685f6e933ac7b1d9c9ba81c56568ca2/src/data/svgs.ts) gives product links and sometimes brand guidelines. These entries have no separate licence or redistribution notes. [The pin](vendor/svgl-pin.json) records the repository licence, redistribution decision, product URL and each available `brandUrl` (Firecrawl, Trello, Vercel, WhatsApp, X and YouTube). Missing or refused redistribution approval and non-MIT entries fail generation.
2. [Simple Icons](https://simpleicons.org) supplies the next 15 marks. The package is CC0-1.0, but individual icons can have other licences. The generator refuses any stated licence other than CC0-1.0. That excludes Anki (AGPL-3.0-only).
3. [gilbarbara/logos](https://github.com/gilbarbara/logos/blob/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/LICENSE.txt) supplies Exa. [Its CC0-1.0 pin](vendor/logos-pin.json) also includes Firecrawl, which svgl takes precedence over.

The marks belong to their owners. Repository licences grant no trademark rights. Use them to identify the service and follow each brand's guidelines.

Both vendored sets are verified against Git blob IDs before parsing. The svgl reader rejects active elements, external references, event handlers and style URLs. It emits only path geometry and solid colours. Gradients use colours from their stops. Masks, filters and shadows never reach the page. Google uses the G outline, Drive uses three clipped colour bands, and Meet and Sheets convert the circle and rounded rectangle to paths.

- svgl has AWS (`aws_light.svg`, `aws_dark.svg`) and LinkedIn (`linkedin.svg`). Both companies asked Simple Icons to remove their marks, so neither is bundled.
- Google Maps and Obsidian keep Simple Icons. svgl's `googleMaps.svg` contains a script element. Its `obsidian.svg` requires gradients that cannot be flattened under [Obsidian's no-recolouring rule](https://obsidian.md/brand).
- The [gilbarbara catalogue](https://github.com/gilbarbara/logos/blob/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/logos.json) names `lumalabs.ai`, a different product from Luma events. Apple Health and ChatGPT likewise do not borrow their vendors' logos.

## Connections coverage

These are the service IDs registered by workers, including the sample worker, and every suite or service in `src/services.ts`. The running page shows only connected workers. The second column names the selected svgl files. The third lists the existing source even when svgl wins. Only **Neither** rows can use a supplied site icon, with letters as the final fallback.

| Service or suite ID | svgl file (light / dark) | Already bundled | Neither |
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
| `cloudflare` | `cloudflare.svg` | Simple Icons | — |
| `confluence` | — | Simple Icons | — |
| `dropout` | — | — | Yes |
| `exa` | — | gilbarbara | — |
| `firecrawl` | `firecrawl.svg` / `firecrawl-dark.svg` | gilbarbara | — |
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
| `messages-bridges-twitter` | `x.svg` / `x_dark.svg` | Simple Icons | — |
| `messages-bridges-whatsapp` | `whatsapp-icon.svg` | Simple Icons | — |
| `migros` | — | — | Yes |
| `miro` | — | Simple Icons | — |
| `nebula` | — | Simple Icons | — |
| `obsidian` | — | Simple Icons | — |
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

Add the ID, title and any eligible icon slug to `src/services.ts`. For a vendored mark, verify the catalogue entry and terms at the pinned commit. Keep the original bytes from `static/library/` (svgl) or `logos/` (gilbarbara) with the blob IDs from the same Git tree. Check the solid paths when an upstream file changes, update the table, then run `pnpm --filter service-logos generate` and `pnpm --filter service-logos test`.
