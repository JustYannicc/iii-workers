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
    // The login page, and its API, where that page keeps the session a renewal needs. Neither is
    // called from here. They are listed here and not in `origins` because web-sessions opens the
    // front page of each origin after a sign-in: the first sends the tab on, the second is a 404.
    { origin: "https://id.asvz.ch" },
    { origin: "https://api.id.asvz.ch" },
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
  // The member app and its identity provider. The app never renews in the background: with its
  // token expired, the next page that needs a sign-in sends the whole tab to the provider, on to
  // the login page (see `apis`), and back. SWITCH edu-ID is left out: a renewal never asks it, and
  // its session opens far more than ASVZ. From the first sign-in started until every account is
  // forgotten, web-sessions refuses to add or remove a host here or in `apis`, so changing the
  // list costs every member a new sign-in.
  origins: [SCHALTER, "https://idp.asvz.ch"],
  // Pages a read may load, none of which changes anything by being loaded. The worker itself
  // loads none: every call it makes is one of the endpoints above.
  pages: ["/tn", "/tn/lessons/*"],
  signed_in: { endpoint: `${API}/MemberPerson` },
} satisfies Site;

/** The site's calls: json and approvedJson take only its id. */
export const asvzKit = defineSite(description);

/** The site's id, which is this worker's name. */
export const SITE_ID = description.id;

export const siteRegistered = asvzKit.registered;

/** The member app's API, as the worker's own paths are written (`/Lessons/…`). */
export const API_PATH = API;
