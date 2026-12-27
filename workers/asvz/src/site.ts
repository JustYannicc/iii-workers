// ASVZ's member app as web-sessions knows it: where it lives, the calls its own pages make, and
// where it keeps the token it sends. web-sessions adds that token to each call; this worker never
// sees it. Only the calls listed here can be made, and only the ones this worker makes are listed.
import type { Site } from "web-sessions/site";
import { defineSite } from "web-sessions/site";

const SCHALTER = "https://schalter.asvz.ch";
const API = "/tn-api/api";

/** ASVZ's member app, including the public timetable. */
const description = {
  apis: [
    {
      // The app keeps its access token in localStorage, as a plain string, and sends it as a
      // bearer token to its own API.
      auth: [
        {
          header: "authorization",
          origin: SCHALTER,
          prefix: "Bearer ",
          storage: "access_token",
        },
      ],
      origin: SCHALTER,
    },
    { origin: "https://www.asvz.ch" },
    // Of the login hosts, web-sessions opens only these cookie pages after a check
    // or sign-in, in this order. A check ends at the first that does not load, so the login API
    // comes first: a renewal needs its cookie. Its status page sees / and /api and /api/sso, where
    // the login page's own calls go, and says whether the browser holds a login there.
    {
      cookie_path: "/api/sso/status",
      login_field: "hasSession",
      origin: "https://api.id.asvz.ch",
    },
    { origin: "https://id.asvz.ch" },
    // The provider's root leads to its admin console. Its robots.txt sees root cookies.
    { cookie_path: "/robots.txt", origin: "https://idp.asvz.ch" },
  ],
  transport: "http",
  endpoints: [
    {
      method: "GET",
      origin: "https://www.asvz.ch",
      path: "/asvz_api/event_search",
    },
    { method: "GET", path: `${API}/Lessons/*` },
    { method: "GET", path: `${API}/Lessons/*/MyEnrollment` },
    { method: "POST", path: `${API}/Lessons/*/Enrollment` },
    { method: "DELETE", path: `${API}/Lessons/*/Enrollment` },
    { method: "GET", path: `${API}/Lessons/*/livestream` },
    { method: "GET", path: `${API}/Enrollments` },
    { method: "GET", path: `${API}/memberships/my` },
    {
      method: "POST",
      path: `${API}/Memberships/*/HealthInsuranceSummary/Request`,
    },
    { method: "GET", path: `${API}/Registrations` },
    { method: "GET", path: `${API}/Registrations/Status/WaitList` },
    { method: "PUT", path: `${API}/Registrations/*/Deleted` },
    { method: "GET", path: `${API}/MemberPerson` },
    { method: "PUT", path: `${API}/MemberPerson` },
  ],
  id: "asvz",
  name: "ASVZ",
  // The app can keep using an expired token for about ten minutes after its API
  // starts refusing it. Without a usable token the whole tab goes to the provider,
  // the login page and back. The app can return before it writes the new token.
  // SWITCH edu-ID is left out because a renewal never asks it, and
  // its session opens far more than ASVZ. From the first sign-in started until every account is
  // forgotten, web-sessions refuses to add or remove a host here or in `apis`, so changing the
  // list costs every member a new sign-in.
  origins: [SCHALTER],
  // Pages a read may load, none of which changes anything by being loaded. The worker itself
  // loads none: every call it makes is one of the endpoints above.
  pages: ["/tn", "/tn/lessons/*"],
  // Its login choice can show for a session that still works, longer than the two visits of a check
  // tell apart. The saved session is looked at again a few times before that is taken as final.
  signed_out_may_pass: true,
  signed_in: {
    endpoint: `${API}/MemberPerson`,
    // The login at the provider ends in the same second as the token, twelve hours after a
    // sign-in. While it lasts the provider gives the app a new token without asking the member.
    renew_before_end_minutes: 120,
    // From the login page's script, still unverified in a browser. A failed session
    // check can also show this choice, so web-sessions confirms it on a second visit.
    signed_out: "app-login-provider-selector app-switch-edu-button button",
  },
} satisfies Site;

/** The site's calls: json and approvedJson take only its id. */
export const asvzKit = defineSite(description);

/** The site's id, which is this worker's name. */
export const SITE_ID = description.id;

export const siteRegistered = asvzKit.registered;

/** The member app's API, as the worker's own paths are written (`/Lessons/…`). */
export const API_PATH = API;
