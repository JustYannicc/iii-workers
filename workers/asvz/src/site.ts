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
  // The member app first, then its sign-in: ASVZ's identity provider, which hands off to SWITCH
  // edu-ID. The app renews its token silently against the identity provider's cookie, so both
  // keep their cookies with the session.
  origins: [SCHALTER, "https://idp.asvz.ch", "https://login.eduid.ch"],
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
