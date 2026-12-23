// @vitest-environment happy-dom
// Render the same three list states independently of any sign-in or other test.
import assert from "node:assert/strict";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "vitest";

import { RowDialogs } from "../../ui/src/row-dialogs.ts";
import { SuiteView } from "../../ui/src/suite-view.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import type { Account, ServiceEntry, SuiteRow } from "../../ui/src/suites.ts";

const unexpected = (): never =>
  assert.fail("Drawing an account started an action");

const draw = (suite: SuiteRow) => {
  const markup = renderToStaticMarkup(
    createElement(
      RowDialogs,
      {
        value: {
          confirm: unexpected,
          ConfirmDialog: ({ open }) => {
            assert.equal(open, false);
            return null;
          },
        },
      },
      createElement(SuiteView, {
        fallen: false,
        give: {
          consent: unexpected,
          forgetInput: unexpected,
          giveInput: unexpected,
          linkKey: unexpected,
          pending: () => false,
          putAwayInputs: () => assert.fail("nothing is put away"),
          removeApp: unexpected,
          saveApp: unexpected,
          saveAppAndSignIn: unexpected,
        },
        manage: {
          bringIn: unexpected,
          checkAgain: unexpected,
          finishSignIn: unexpected,
          checkImport: unexpected,
          discard: unexpected,
          label: unexpected,
          leaveOut: unexpected,
          makeDefault: unexpected,
          remove: unexpected,
          rename: unexpected,
        },
        onStart: unexpected,
        onStopWaiting: unexpected,
        openTab: unexpected,
        problem: null,
        renderWay: unexpected,
        suite,
        undo: undefined,
        waiting: false,
      })
    )
  );
  assert.doesNotMatch(markup, /GH_TOKEN|secret:\/\//iu);
  const page = new DOMParser().parseFromString(markup, "text/html");
  assert.equal(page.querySelector("h3")?.textContent, "GitHub");
  return page;
};

const serveOrigin = (network: string) =>
  `https://connect.${network}.ts.net:8443`;
const SERVE = serveOrigin("example");
const REVIEW = `${SERVE}/connect/deliver?service=github&account=main`;

const github = (base: string, step: "setup" | "review" | "allowed") => {
  const connected = step !== "setup";
  const service: ServiceEntry = {
    accounts: connected ? ["main"] : [],
    connecting: { app_from: { url: "https://example.com/settings/apps/new" } },
    declared: {
      kind: "key",
      one_copy: true,
      owner: "running",
      readers: "owner",
      review_accounts:
        step === "review" ? [{ account: "main", url: REVIEW }] : [],
    },
    id: "github",
    name: "GitHub",
    sign_in_url: `${base}/connect/start?service=github`,
    suite: "github",
    suite_name: "GitHub",
    takes: "sign_in",
  };
  const account: Account = {
    account: "main",
    connected_at: "2026-01-01T00:00:00Z",
    default: true,
    ...(step === "allowed"
      ? { delivers: true as const }
      : { delivery_pending: true as const }),
    identity: { id: "101", name: "example-login" },
    labels: [],
    scopes: ["read:user", "repo"],
    service: service.id,
    services: [service.id],
    sign_in_url: service.sign_in_url,
    proof: "proved",
    status: "connected",
  };
  const [suite] = suitesOf([service], connected ? [account] : [], [
    {
      accounts_bound: connected ? [account.account] : [],
      default: connected,
      secret_set: connected,
      name: service.name,
      redirect_uri: `${base}/connect/callback`,
      services: [service.id],
      state: connected ? "set" : "needed",
      suite: service.id,
    },
  ]);
  assert.ok(suite);
  return suite;
};

test.each([SERVE, "https://auth.example.com"])(
  "GitHub with callback at %s offers Review on Serve until allowed",
  (base) => {
    const setup = draw(github(base, "setup"));
    assert.match(setup.body.textContent, /Set up the app/u);
    const waiting = draw(github(base, "review"));
    assert.match(waiting.body.textContent, /Not in use yet/u);
    assert.doesNotMatch(waiting.body.textContent, /Active|next check/u);
    assert.ok(
      waiting.querySelector('[aria-label="Add another GitHub account"]')
    );
    assert.match(waiting.body.textContent, /example-login/u);
    const link = 'a[aria-label^="Review "]';
    assert.equal(waiting.querySelector(link)?.getAttribute("href"), REVIEW);
    const allowed = draw(github(base, "allowed"));
    assert.equal(allowed.querySelector(link), null);
    assert.doesNotMatch(allowed.body.textContent, /Not in use yet/u);
    assert.match(allowed.body.textContent, /Connected/u);
    assert.match(allowed.body.textContent, /Active/u);
    assert.ok(
      allowed.querySelector('[aria-label="Add another GitHub account"]')
    );
  }
);
