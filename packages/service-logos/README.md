# service-logos

The logo of each service a worker of this repository offers, by its service id (`todoist`, `google-drive`, `zoho-people`), for any page that shows services: a page in iii's console or one outside it. It also has the marks a service declared to Connect may wear (`cloudflare`, `tailscale`): a declared entry names one with `logo` (Connect's README, "Services whoever runs the engine declares").

```tsx
import { ServiceLogo } from "service-logos/react";

<ServiceLogo service="todoist" />;
<ServiceLogo decorative service="todoist" size={32} />; // beside the service's written name
<ServiceLogo name="Chat" service="some-worker-chat" src={iconDataUrl} />;
```

`ServiceLogo` needs no stylesheet. It picks the first available option below.

- **A bundled mark** always wins. The inline SVG is drawn in its brand colour. A colour that would all but vanish on one of the two themes (under 1.5:1 against near-black or white, as black marks are on a dark page) is drawn in the text colour instead.
- **A supplied PNG** fills the tile when there is no bundled mark. Pass the engine's re-encoded icon as `src`. Only `data:image/png;base64,…` URLs are accepted. A missing, rejected or broken image falls back to the letters.
- **A monogram** shows the service's initials in a rounded square in the text colour. AWS and SBB keep their acronyms.
- **Name:** the SVG takes its name from its `<title>`. A PNG's wrapper has the same accessible name and the image has empty alt text. Pass `decorative` when the name is written beside it, so a screen reader says it once. For an id this package does not know, pass `name`, the name the service registered under: the monogram and the title take it instead of the id's words (`<ServiceLogo name="Chat" service="some-worker-chat" />` shows CH).
- **Size:** 24 when left out. iii's console lint refuses icon sizes under 16. A monogram of one or two letters stays at the console's 11px floor from 24 up; one of three (AWS, SBB) from 32 up.

`logoOf(service, name?)` gives the same as data: `{ kind: "icon", title, hex, path }` (a 24 by 24 path) or `{ kind: "monogram", title, letters }`. A more specific id Connect uses takes the entry of the longest id here that it starts with, followed by a hyphen: `google-maps-routes` takes `google-maps`'s, `plex-tv` takes `plex`'s, and so on. `serviceOf(service)` gives that entry, or `undefined`.

## Where the marks come from

[Simple Icons](https://simpleicons.org) supplies 38 marks at the version pinned in `package.json`. [gilbarbara/logos](https://github.com/gilbarbara/logos) supplies **Exa** and **Firecrawl**. Both icon variants have a single solid fill. The generator centres and scales their paths into the same 24 by 24 box, preserving the aspect ratio. The same contrast rule applies to all 40 marks.

`vendor/logos-pin.json` records the upstream commit, Git blob id and licence for each file under `vendor/logos/`. To update, take the original bytes from the upstream commit's `logos/` directory and the blob ids from its Git tree. Check the catalogue and licence at that commit. The generator checks the bytes offline and accepts only the pinned layout with a single path. Both sources pass through `scripts/render.ts`. Only the title, colour and path of each mark named in `src/services.ts` go into `src/icons.ts`. Tests check the pins and generated file.

- The [set's licence](https://github.com/gilbarbara/logos/blob/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/LICENSE.txt) is CC0-1.0. Simple Icons also uses CC0-1.0 and warns that individual marks can have other licences. The generator refuses any mark whose data names another licence.
- The marks belong to their respective owners and identify the services. CC0 grants no trademark rights. Check each brand's guidelines before using its mark elsewhere.

These services have no bundled mark and default to letters.

- **Removed at the brand's request** from Simple Icons — AWS and LinkedIn.
- **No matching mark selected** — ASVZ, Beeper, ChatGPT, Dropout, Migros, SBB and Withings.
- **Luma** — the [catalogue](https://github.com/gilbarbara/logos/blob/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/logos.json) links both Luma files to `lumalabs.ai`. The worker serves the events product at `lu.ma`.
- **Under another licence:** Anki (AGPL-3.0-only).
- **The brand's rules:** Apple Health, which is not in Simple Icons, and whose maker's guidelines bar the Apple logo in its place.
- **No mark of its own**, where another product's would misname it: Google Admin, Google Contacts, Google Health, Jira Service Management, Zoho People.

## Adding a service

Add its id, its name and, when Simple Icons has its own mark, the slug to `src/services.ts`, then run `pnpm --filter service-logos generate`. A test fails when a worker that defines or registers a service has no entry.
