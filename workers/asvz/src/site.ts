// ASVZ's member app as web-sessions knows it: where it lives, the calls its own pages make, and
// where it keeps the token it sends. web-sessions adds that token to each call; this worker never
// sees it. Only the calls listed here can be made, and only the ones this worker makes are listed.
// Every account of the site must leave by the worker's egress route (`require_egress`): its
// sign-in, web-sessions' own checks and every call alike, refused before anything is sent
// otherwise. With no route named, the site is not registered at all.
import { Effect, Layer, Result } from "effect";
import type { Site } from "web-sessions/site";
import { defineSite } from "web-sessions/site";

import { routeName } from "./egress.ts";

const SCHALTER = "https://schalter.asvz.ch";
const API = "/tn-api/api";

/** ASVZ's member app, without the route its accounts must leave by. */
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
} satisfies Site;

/** The site's calls: json and approvedJson take only its id, whatever route it is registered with. */
export const asvzKit = defineSite(description);

/** The site's id, which is this worker's name. */
export const SITE_ID = description.id;

/** The site as web-sessions takes it: every account leaves by `route`. */
export const siteFor = (route: string) =>
  defineSite({ ...description, require_egress: route });

/**
 * Registers the site when the worker starts, with the route from its environment; with none, the
 * site is not registered, and every signed-in call is refused for want of a route anyway.
 */
export const siteRegistered = Layer.unwrap(
  Effect.gen(function* registering() {
    const route = yield* Effect.result(routeName);
    if (Result.isFailure(route)) {
      yield* Effect.logWarning(
        "ASVZ_EGRESS_ROUTE names no route: ASVZ is not registered with web-sessions"
      );
      return Layer.empty;
    }
    return siteFor(route.success).registered;
  })
);

/** The member app's API, as the worker's own paths are written (`/Lessons/…`). */
export const API_PATH = API;
