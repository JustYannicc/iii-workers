// LinkedIn, described once for web-sessions: the pages a run may visit, how to tell the member is
// signed in, and the pages that mean the person is needed. No JSON endpoint is listed: every edit
// goes through LinkedIn's own forms, as a person makes it.
import { Effect, Layer, Schedule, Stream } from "effect";
import { call, failureName } from "iii-effect";
import { registrationContract, register } from "web-sessions/contracts";
import { defineSite } from "web-sessions/site";
import type { Site } from "web-sessions/site";

import { PACE_MS, settings } from "./settings.ts";

/** A stand-in on this machine: the only origin LINKEDIN_SITE_ORIGIN may move the site to. */
const LOOPBACK = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/u;

/**
 * For a proof against a stand-in only: LINKEDIN_SITE_ORIGIN, from the machine's environment (never
 * a setting, which any caller of configuration::set could change), moves the site to a loopback
 * origin, which web-sessions takes only with WEB_SESSIONS_ALLOW_LOOPBACK=1. Any other value is
 * ignored, so it can never move LinkedIn's site to another public host.
 */
export const originFrom = (asked: string | undefined) => {
  const standIn =
    asked !== undefined && LOOPBACK.test(asked) ? asked : undefined;
  return {
    /** A value that was not a loopback origin, and so was ignored. */
    ignored:
      asked !== undefined && asked !== "" && standIn === undefined
        ? asked
        : undefined,
    origin: standIn ?? "https://www.linkedin.com",
  };
};

const where = originFrom(process.env.LINKEDIN_SITE_ORIGIN);
/** A LINKEDIN_SITE_ORIGIN that was not a loopback origin, and so was ignored. */
export const ignoredOrigin = where.ignored;

/** LinkedIn's description at a pace; the pace is a setting, the rest is LinkedIn's shape. */
const description = (pace_ms: number): Site => ({
  endpoints: [],
  id: "linkedin",
  name: "LinkedIn",
  origins: [where.origin],
  pace_ms,
  pages: [
    "/feed/",
    "/feed/update/*/",
    "/in/*/",
    "/in/*/details/*/",
    "/in/*/edit/**",
    "/in/*/opportunities/job-opportunities/edit/",
    "/login",
  ],
  sign_in: {
    password: "#password",
    path: "/login",
    submit: 'button[type="submit"]',
    username: "#username",
  },
  // Signed in when the feed answers: LinkedIn sends a visitor from /feed/ to its sign-in page with
  // a redirect. Its pages are CSS modules now, whose class names are hashes that change with each
  // build, and its nav is drawn after the page loads, so no element is a lasting sign.
  signed_in: {
    endpoint: "/feed/",
    redirects: {
      challenge: [
        "/checkpoint",
        "/security/challenge",
        "/challenge",
        "/security-verification",
      ],
      consent: [
        "/consent",
        "/checkpoint/consent",
        "/oauth/v2/authorization",
        "/psettings/consent",
      ],
      login: ["/uas/login", "/login"],
    },
  },
  trouble: {
    // Arkose's puzzle, which LinkedIn shows on sign-in and on its security checks.
    captcha: ['iframe[src*="arkoselabs"]', "#captcha-internal"],
    // "Let's do a quick security check": the checkpoint asks the member to prove it is them.
    confirm_identity: [
      'form[action*="/checkpoint/challenge"]',
      "#email-pin-challenge",
      'input[name="pin"]',
    ],
    second_factor: ["#two-step-challenge", 'input[name="verificationCode"]'],
  },
});

export const describeLinkedIn = (pace: number): Site => {
  const site = description(pace);
  return { ...site, contract: registrationContract(site) };
};

export const linkedin = defineSite(describeLinkedIn(PACE_MS));

/**
 * Registers LinkedIn with web-sessions at the pace in the settings, and again whenever a person
 * changes it (the stream starts with the current value). The engine names this worker as the
 * caller, so the site is linkedin's, and every later web-sessions call comes from this worker too. A newer pace replaces a registration
 * still waiting for web-sessions to answer. The retry is web-sessions' own `registered`'s.
 */
export const registered = settings.changes.pipe(
  Stream.map((current) => current.pace_ms),
  Stream.changes,
  Stream.switchMap((pace) =>
    Stream.fromEffect(
      call(register, describeLinkedIn(pace)).pipe(
        Effect.tapError((failure) =>
          Effect.logWarning(
            `web-sessions is not answering: ${failureName(failure)}`
          )
        ),
        Effect.retry({
          schedule: Schedule.spaced("5 seconds"),
          while: (failure) =>
            failure._tag === "CallFailed" || failure._tag === "SiteUnavailable",
        }),
        Effect.catchTag("NotAllowed", (failure) =>
          Effect.logError(
            `web-sessions does not take this site: ${failureName(failure)}`
          )
        )
      )
    )
  ),
  Stream.runDrain,
  Effect.forkScoped,
  Layer.effectDiscard
);
