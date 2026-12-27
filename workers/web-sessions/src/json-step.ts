// The `json` step: one of the site's own endpoints called from inside the page, with what the
// page itself would send (the session's derived credentials, the tokens its pages fetch).
import { Clock, Effect } from "effect";

import { headersFor } from "./auth.ts";
import { takesTokens, withTokens } from "./body-tokens.ts";
import { BrowserFailed } from "./browser.ts";
import { NotAllowed } from "./contracts.ts";
import { endpointUrl, limited, onlyJson, signedOut } from "./rules.ts";
import { needsPerson } from "./session.ts";
import type { Run, StepOf } from "./steps.ts";
import { refusedCall, sentOf, tokenSaysWho, tokensFromPage } from "./tokens.ts";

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
    yield* takesTokens(r.site, url, step.body);
    yield* r.take;
    const nowMs = yield* Clock.currentTimeMillis;
    // The tokens the page would fetch for this host, fetched from the page itself.
    const tokens = yield* tokensFromPage({ ...r, nowMs, url });
    r.used.push(...sentOf(tokens));
    const body = withTokens(step.body, tokens.fields);
    // What a refusal that needs nobody goes back to: that one ends the run with its session saved. Any
    // other end keeps what the tab holds, since the page's own host renews the person's cookies too.
    const before =
      !r.visitor && tokenSaysWho(r.site, url.origin)
        ? yield* r.snapshot
        : undefined;
    const answer = yield* r.tab.fetch(step.method, url.href, body, {
      headers: {
        ...headersFor(r.site, r.saved, url, nowMs),
        ...tokens.headers,
      },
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
      r.undo.before = before;
      r.undo.failed = true;
      return yield* refusedCall(
        r.site,
        r.account,
        { method: step.method, status: answer.status },
        url.origin
      );
    }
    yield* limited(r.site, answer, r.gapMs);
    yield* onlyJson(r.site, answer);
    return { as: step.as, value: { body: answer.body, status: answer.status } };
  });
