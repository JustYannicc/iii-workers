import { defineService } from "connect/service";
import { defineSite } from "web-sessions/site";

import manifest from "../package.json" with { type: "json" };

const home = "https://www.sbb.ch";
// The bare address is an empty page whose script moves on to a language. Check on one directly.
const checkPage = "/en";
/** Where the site's pages get the person's token, from the session on sbb.ch. */
const LOGIN = "https://login.sbb.ch";
/** SBB's API for its own site. It takes calls that change the account too: see queries.ts. */
export const API = "https://graphql.www.sbb.ch";
const visitorButton = 'sbb-header-button[data-testid="login"]';

// The person signs in by hand. Keep only SBB's session after the SwissPass handoff.
export const site = defineSite({
  // Read from the site's own scripts on 26 December 2026; no call has been made as a customer yet.
  apis: [
    {
      auth: [
        {
          // The pages send the token as a variable of the query, never as a header.
          in_body: "variables.swisspassToken",
          token: {
            field: "accessToken",
            method: "GET",
            origin: LOGIN,
            path: "/access-token?preset=sbb&silent=true",
            // What it answers a visitor, with nothing in it.
            signed_out_status: 204,
          },
        },
      ],
      headers: {
        "apollographql-client-name": "sbb-webshop-home",
        "apollographql-client-origin": home,
        "apollographql-client-version": "19.2.2",
      },
      origin: API,
    },
    { origin: LOGIN },
  ],
  endpoints: [
    { method: "GET", origin: LOGIN, path: "/access-token" },
    { method: "POST", origin: API, path: "/" },
  ],
  id: manifest.name,
  name: "SBB",
  origins: [home],
  pages: ["/", checkPage],
  // The header draws this menu once the page holds the person's token, in every language, and a
  // sign-in button without an id until then.
  signed_in: {
    css: "sbb-header-button#user-menu-trigger",
    path: checkPage,
    signed_out: visitorButton,
  },
  // While the address of the token is down, SBB's own page shows a member the visitor's button.
  signed_out_may_pass: true,
  // It leads to SwissPass, at an address made for each sign-in.
  sign_in_start: { click: visitorButton, path: checkPage },
  // SBB refuses a client that is not a browser: its API is called from the site's own page.
  transport: "page",
});

export const web = defineService({
  api: { base_url: home },
  auth: { site: site.site.id, type: "web_session" },
  id: site.site.id,
  name: "SBB",
});
