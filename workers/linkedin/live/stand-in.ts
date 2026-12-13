// The tests' stand-in LinkedIn (tests/stand-in/site.ts) on a fixed loopback port, for a proof on a
// scratch engine: its sign-in form, profile, details pages and edit forms, shaped like LinkedIn's.
// Run the worker with LINKEDIN_SITE_ORIGIN=http://127.0.0.1:<port>, and web-sessions with
// WEB_SESSIONS_ALLOW_LOOPBACK=1. Every value is made up; nothing here reaches LinkedIn.
//
//   node live/stand-in.ts [port]     (4731 when left out)
//
// GET /__state answers every post that changed the profile and the profile as it stands, for the
// proof to check; POST /__role?id=<id>&title=<title> renames a role, as the person might
// elsewhere between a preview and its save.
import type { ServerResponse } from "node:http";

import { startStandIn } from "../tests/stand-in/site.ts";
import type { Live } from "../tests/stand-in/site.ts";

const DEFAULT_PORT = 4731;
const port = Number(process.argv[2] ?? DEFAULT_PORT);

/** What GET /__state answers: the writes, and what the profile shows now. */
const stateOf = (site: Live) => ({
  profile: {
    about: site.profile.about,
    headline: site.profile.headline,
    roles: Object.fromEntries(
      [...site.profile.roles].map(([id, role]) => [id, role.title])
    ),
  },
  writes: site.writes,
});

/** What the controls answer: the stand-in's state, or why a control did nothing. */
type Answer = ReturnType<typeof stateOf> | { readonly error: string };

const json = (res: ServerResponse, status: number, body: Answer) => {
  res
    .writeHead(status, { "content-type": "application/json" })
    .end(JSON.stringify(body));
};

const site = await startStandIn({
  control: (req, res, url, standIn) => {
    if (req.method === "GET" && url.pathname === "/__state") {
      json(res, 200, stateOf(standIn));
      return true;
    }
    if (req.method === "POST" && url.pathname === "/__role") {
      const role = standIn.profile.roles.get(url.searchParams.get("id") ?? "");
      const title = url.searchParams.get("title");
      if (role === undefined || title === null) {
        json(res, 404, { error: "no such role, or no title" });
        return true;
      }
      role.title = title;
      json(res, 200, stateOf(standIn));
      return true;
    }
    return false;
  },
  port,
});

console.log(`stand-in LinkedIn on ${site.origin}`);
