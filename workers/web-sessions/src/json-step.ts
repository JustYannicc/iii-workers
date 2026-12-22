// The `json` step: one of the site's own endpoints called from inside the page, with what the
// page itself would send (the session's derived credentials, the tokens its pages fetch).
import { Clock, Effect } from "effect";

import { headersFor } from "./auth.ts";
import { BrowserFailed } from "./browser.ts";
import { NotAllowed } from "./contracts.ts";
import { endpointUrl, hostsOf, limited, onlyJson, signedOut } from "./rules.ts";
import { needsPerson } from "./session.ts";
import type { Run, StepOf } from "./steps.ts";
import { forgetTokens, tokenHeaders } from "./tokens.ts";

export const json = (r: Run, step: StepOf<"json">) =>
  Effect.gen(function* jsonStep() {
    if (step.method === "GET" && step.body !== undefined) {
      return yield* new NotAllowed({
        reason:
          "a GET carries no body; a call that changes something uses its own method",
        site: r.site.id,
      });
    }
    // A page calls its own origin: the endpoint declared there, whatever other hosts declare.
    const page = yield* r.tab.probe({});
    const url = new URL(
      yield* endpointUrl(r.site, step.method, step.path, page.origin)
    );
    if (url.origin !== page.origin) {
      return yield* new NotAllowed({
        reason: `a page calls only its own origin; call ${url.origin} with web-sessions::json`,
        site: r.site.id,
      });
    }
    yield* r.take;
    const nowMs = yield* Clock.currentTimeMillis;
    // The tokens the page would fetch for this host, fetched from the page itself.
    const tokens = yield* tokenHeaders(
      r.site,
      r.account,
      url,
      (method, at, body, want) =>
        r.take.pipe(
          Effect.andThen(
            r.tab.fetch(method, at.href, body, {
              allowed: hostsOf(r.site),
              headers: headersFor(r.site, r.saved, at, nowMs),
              want,
            })
          )
        ),
      nowMs,
      r.visitor
    );
    r.used.push(...Object.values(tokens));
    const answer = yield* r.tab.fetch(step.method, url.href, step.body, {
      headers: { ...headersFor(r.site, r.saved, url, nowMs), ...tokens },
    });
    if (answer.status === 0) {
      return yield* new BrowserFailed({
        reason: "the page could not call the endpoint",
      });
    }
    if (!r.visitor && answer.challenged === true) {
      return yield* needsPerson(r.site, r.account, "captcha");
    }
    if (!r.visitor && signedOut(r.site, answer)) {
      forgetTokens(r.site.id, r.account);
      return yield* needsPerson(r.site, r.account, "signed_out");
    }
    yield* limited(r.site, answer, r.gapMs);
    yield* onlyJson(r.site, answer);
    return { as: step.as, value: { body: answer.body, status: answer.status } };
  });
