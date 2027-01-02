// Connect links the API account to its website account. The two names may differ.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { ApprovalSpec, PersonApproved } from "person-approval";
import { MaybeDone } from "web-sessions/site";
import type { Step } from "web-sessions/site";

import {
  BrowserUnavailable,
  Page,
  readPage,
  WebSignInRequired,
} from "./contracts/pages.ts";
import { peopleAt, service } from "./service.ts";
import { onPage, views, website } from "./site.ts";

const signIn = () =>
  new WebSignInRequired({ reason: "Zoho People needs your website sign-in." });
const unavailable = () =>
  new BrowserUnavailable({
    reason:
      "The page, account or attendance button did not match what was expected.",
  });

const linked = Effect.fnUntraced(function* linkedAccount(
  name: string | undefined
) {
  const found = yield* service.find(name);
  const account = found.web_accounts?.[website.site.id];
  if (
    account === undefined ||
    found.identity_unknown === true ||
    found.identity.name.trim() === ""
  ) {
    return yield* signIn();
  }
  return {
    account,
    origin: peopleAt(found.site ?? "zoho.com"),
    who: found.identity.name,
  };
});

// The address includes the organisation. A failure may also quote text from the page.
const safeFailure = (failure: { readonly _tag: string }) =>
  failure._tag === "NeedsPerson" ? signIn() : unavailable();

const open = (
  fragment: string,
  who: string,
  ready: string
): readonly Step[] => [
  { do: "go", path: "/" },
  { do: "fragment", fragment },
  { do: "wait", target: { css: onPage.account } },
  { do: "wait", target: { css: ready } },
  { do: "expect", css: onPage.account, text: who, equals: true },
];

export const readPageLive = implement(readPage, (input) =>
  Effect.gen(function* pageRead() {
    const log = yield* EvlogLogger;
    log.set({ "zoho-people": { route: "website" } });
    if (!views.includes(input.page)) {
      return yield* new BrowserUnavailable({
        reason: `Choose one of these views: ${views.join(", ")}.`,
      });
    }
    const { account, origin, who } = yield* linked(input.account);
    const { results } = yield* website
      .run(
        {
          account,
          origin,
          intent: "read",
          steps: [
            ...open(input.page, who, onPage.content),
            {
              do: "read",
              as: "page",
              fields: {
                text: { css: onPage.content },
                title: { css: onPage.title },
              },
            },
          ],
        },
        { timeout: "2 minutes" }
      )
      .pipe(Effect.mapError(safeFailure));
    return yield* website
      .as(
        Page,
        "view"
      )(results.page)
      .pipe(Effect.mapError(unavailable));
  })
);

const attendanceSteps = (who: string, other: string): readonly Step[] => [
  ...open(onPage.dashboard, who, onPage.button),
  {
    do: "preview",
    as: "button",
    fields: { label: { css: onPage.button } },
    act: "label",
  },
  { do: "click", target: { css: onPage.button }, commits: true },
  // A text target can also find another control. Check the original control itself.
  { do: "wait", target: { text: other }, timeout_ms: 3000 },
  { do: "expect", css: onPage.button, text: other, equals: true },
];

export const pressCheck = (
  name: string | undefined,
  direction: "in" | "out",
  proof: PersonApproved<ApprovalSpec>
) =>
  Effect.gen(function* press() {
    const { account, origin, who } = yield* linked(name);
    const steps = attendanceSteps(
      who,
      direction === "in" ? onPage.out : onPage.in
    );
    const intent = yield* website
      .approvedWrite(proof, {
        account,
        origin,
        steps,
        shows: {},
        write: `Check ${direction} now in Zoho People`,
      })
      .pipe(Effect.mapError(unavailable));
    const answer = yield* website
      .run({ account, origin, steps, intent }, { timeout: "2 minutes" })
      .pipe(
        Effect.mapError((failure) => {
          if (failure._tag === "MaybeDone") {
            return failure;
          }
          if (failure._tag === "CallFailed") {
            const click = steps.findIndex((step) => step.do === "click") + 1;
            return new MaybeDone({
              site: website.site.id,
              step: click,
              committed: click,
              cause: "SiteUnavailable",
            });
          }
          return safeFailure(failure);
        })
      );
    if (answer.stopped !== undefined) {
      return yield* unavailable();
    }
    return { ok: true as const };
  });
