// ASVZ's member app as web-sessions knows it: where it lives, the calls its own pages make, and
// where it keeps the token it sends. web-sessions adds that token to each call; this worker never
// sees it. Only the calls listed here can be made, and only the ones this worker makes are listed.
// It is not registered (see the README's Signing in): web-sessions does not hold a sign-in and its
// own checks of an account to the exit-node route, so ASVZ stays a site it does not know.
import { defineSite } from "web-sessions/site";

const SCHALTER = "https://schalter.asvz.ch";
const API = "/tn-api/api";

export const asvzSite = defineSite({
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
  ],
  endpoints: [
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
});

/** The member app's API, as the worker's own paths are written (`/Lessons/…`). */
export const API_PATH = API;
