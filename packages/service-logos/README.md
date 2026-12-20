# service-logos

The logo of each service a worker of this repository offers, by its service id (`todoist`, `google-drive`, `zoho-people`), for any page that shows services: a page in iii's console or one outside it. It also has the marks a service declared to Connect may wear (`cloudflare`, `tailscale`): a declared entry names one with `logo` (Connect's README, "Services whoever runs the engine declares").

```tsx
import { ServiceLogo } from "service-logos/react";

<ServiceLogo service="todoist" />;
<ServiceLogo decorative service="todoist" size={32} />; // beside the service's written name
```

`ServiceLogo` draws an inline SVG with nothing but attributes, so it needs no stylesheet and fits a page's scoped CSS.

- **A mark** is drawn in its brand colour. A colour that would all but vanish on one of the two themes (under 1.5:1 against near-black or white, as black marks are on a dark page) is drawn in the text colour instead.
- **No mark:** a service with no mark, and an id this package does not know, is drawn as its initials in a rounded square in the text colour, or as its acronym where the initials would misread it (AWS, SBB).
- **Name:** the SVG is an image named by its `<title>`. Pass `decorative` when the name is written beside it, so a screen reader says it once. For an id this package does not know, pass `name`, the name the service registered under: the monogram and the title take it instead of the id's words (`<ServiceLogo name="Chat" service="some-worker-chat" />` is C, not SW).
- **Size:** 24 when left out. iii's console lint refuses icon sizes under 16. A monogram of one or two letters stays at the console's 11px floor from 24 up; one of three (AWS, SBB) from 32 up.

`logoOf(service, name?)` gives the same as data: `{ kind: "icon", title, hex, path }` (a 24 by 24 path) or `{ kind: "monogram", title, letters }`. A more specific id Connect uses takes the entry of the longest id here that it starts with, followed by a hyphen: `google-maps-routes` takes `google-maps`'s, `plex-tv` takes `plex`'s, and so on. `serviceOf(service)` gives that entry, or `undefined`.

## Where the marks come from

From [Simple Icons](https://simpleicons.org), the version `package.json` pins.

- **What is copied:** `scripts/generate.ts` copies only the icons `src/services.ts` names into `src/icons.ts`. A page carries all 38 in 31,264 bytes minified by esbuild (React left out), about 13.3 KB gzipped. A test holds `src/icons.ts` to what the pinned version renders.
- **Licence:** Simple Icons is released under CC0-1.0, and its disclaimer says that does not imply every icon in it is. Its data gives a licence for some icons. The generator refuses any icon whose data names a licence other than CC0-1.0; none of the icons copied here has one.
- **Trademarks:** the marks are their owners' trademarks, shown only to name each service beside its name. Anyone showing them elsewhere should read the brand's own guidelines; Simple Icons' data links them where it has them.

These services are drawn as a monogram:

- **Not in Simple Icons**, several because the brand asked for its removal: ASVZ, AWS, Beeper, ChatGPT, Dropout, Exa, Firecrawl, LinkedIn, Luma, Migros, SBB, Withings.
- **Under another licence:** Anki (AGPL-3.0-only).
- **The brand's rules:** Apple Health, which is not in Simple Icons, and whose maker's guidelines bar the Apple logo in its place.
- **No mark of its own**, where another product's would misname it: Google Admin, Google Contacts, Google Health, Jira Service Management, Zoho People.

## Adding a service

Add its id, its name and, when Simple Icons has its own mark, the slug to `src/services.ts`, then run `pnpm --filter service-logos generate`. A test fails when a worker that defines or registers a service has no entry.
