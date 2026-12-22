// @vitest-environment happy-dom
// The AWS stand-in is on another loopback port, which happy-dom's fetch would refuse as a page's.
// @vitest-environment-options { "settings": { "fetch": { "disableSameOriginPolicy": true } } }
// AWS's sign-in on its Connections row, on connect's own handlers and the AWS stand-in: the code
// and AWS's page are on the row, no tab of connect's opens, and every ending is said there.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema } from "effect";
import type { Layer } from "effect";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { accountAttemptLive } from "../../src/attempts.ts";
import {
  accountAttempt,
  codeSignIn,
  NameTaken,
  NotOwner,
  SignInFailed,
  UnknownService,
} from "../../src/contracts.ts";
import { codeSignInLive } from "../../src/device-start.ts";
import { listAccountsLive } from "../../src/functions.ts";
import { listServicesLive, registerServiceLive } from "../../src/services.ts";
import { as } from "../amazon-world.ts";
import { setup } from "../device-world.ts";
import { open } from "../harness.ts";
import type { World } from "../harness.ts";
import { answers } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";

const readStart = Schema.decodeUnknownSync(codeSignIn.input);
const readAttempt = Schema.decodeUnknownSync(accountAttempt.input);
const sendFailure = Schema.encodeUnknownSync(
  Schema.Union([UnknownService, NotOwner, SignInFailed, NameTaken])
);

const START = codeSignIn.id;
const AWS_PAGE = `a[aria-label="Open AWS's page"]`;
const PORTAL = "example.awsapps.com";

/** The field a label of the open sheet names. */
const field = (label: string) => {
  const named = [...document.querySelectorAll("label")].find((each) =>
    each.textContent.includes(label)
  );
  const input = document.querySelector(`#${CSS.escape(named?.htmlFor ?? "")}`);
  assert.ok(input instanceof HTMLInputElement, label);
  return input;
};

const type = (label: string, text: string) => {
  act(() => {
    const input = field(label);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const submit = async () => {
  await act(async () => {
    field("portal").form?.requestSubmit();
    await Promise.resolve();
  });
};

const mounted = async (before: "new" | "signed out" = "new") => {
  const { aws, stand, world } = await setup();
  stand.answer = "hold";
  stand.intervalSeconds = 0.05;
  const { close, run } = open(world);
  onTestFinished(close);
  const value = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<World["layer"]>>
  ): Promise<A> => {
    const exit = await run(effect);
    if (Exit.isSuccess(exit)) {
      return exit.value;
    }
    throw typedFailure(
      START,
      sendFailure(Option.getOrThrow(Exit.findErrorOption(exit)))
    );
  };
  await value(registerServiceLive.handler(aws).pipe(as("aws")));
  const ended = async (attempt: typeof accountAttempt.input.Type) =>
    await value(
      accountAttemptLive
        .handler(attempt)
        .pipe(Effect.repeat({ until: (answer) => answer.state !== "waiting" }))
    );
  if (before === "signed out") {
    const { account, attempt } = await value(
      codeSignInLive.handler({
        region: "eu-west-1",
        service: "aws",
        site: PORTAL,
      })
    );
    stand.answer = "approve";
    const { state } = await ended({ attempt });
    assert.equal(state, "done");
    stand.answer = "hold";
    world.changeAccount("aws", account, (record) => ({
      ...record,
      status: "needs_sign_in",
    }));
  }
  const reply = answers([]);
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case "connect::services::list": {
        return await value(listServicesLive.handler({}));
      }
      case "connect::accounts::list": {
        return await value(listAccountsLive.handler({}));
      }
      case accountAttempt.id: {
        // Answered once it has ended, so no test waits out the page's pause between two reads.
        return await ended(readAttempt(payload));
      }
      case START: {
        return await value(codeSignInLive.handler(readStart(payload)));
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client);
  /** The button of the account's row that signs it in again. */
  const reconnect = () => {
    const found = [...page.container.querySelectorAll("button")].find((each) =>
      /^Reconnect for .* at AWS$/u.test(each.getAttribute("aria-label") ?? "")
    );
    assert.ok(found, page.container.textContent);
    return found;
  };
  await vi.waitFor(() => {
    if (before === "new") {
      page.button("Connect AWS");
    } else {
      reconnect();
    }
  });
  /** The row's link to AWS's own page, once it shows the code. */
  const awsPage = async () =>
    await vi.waitFor(() => {
      const link = page.container.querySelector<HTMLAnchorElement>(AWS_PAGE);
      assert.ok(link, page.container.textContent);
      return link;
    });
  const text = () => searchList(page.container).list()?.textContent ?? "";
  /** Fills the sheet the row opens and starts the sign-in. */
  const start = async () => {
    await page.press("Connect AWS");
    type("portal", PORTAL);
    type("region", "eu-west-1");
    await submit();
  };
  return { ...page, awsPage, reconnect, stand, start, text };
};

test("AWS's code and page are on the row, no tab of connect's opens, and approving connects it", async () => {
  const page = await mounted();
  // Before the click: nothing says a new tab opens.
  assert.equal(page.button("Connect AWS").querySelector("svg"), null);
  assert.doesNotMatch(page.text(), /new tab/u);
  await page.start();
  const link = await page.awsPage();
  assert.equal(link.getAttribute("href"), page.stand.link);
  assert.match(link.rel, /noopener/u);
  assert.match(link.textContent, /Open AWS's page/u);
  assert.ok(page.text().includes(page.stand.userCode));
  assert.deepEqual(page.tabs, []);
  page.stand.answer = "approve";
  await vi.waitFor(() => {
    assert.match(page.text(), /Connected/u);
    assert.ok(!page.text().includes(page.stand.userCode));
  });
  assert.deepEqual(page.tabs, []);
});

test("a declined sign-in says so on the row, and what was typed is still there to try again", async () => {
  const page = await mounted();
  await page.start();
  await page.awsPage();
  page.stand.answer = "decline";
  await vi.waitFor(() => {
    assert.match(page.text(), /access was declined at AWS/u);
  });
  assert.equal(page.container.querySelector(AWS_PAGE), null);
  await page.press("Connect AWS");
  assert.equal(field("portal").value, PORTAL);
  assert.equal(field("region").value, "eu-west-1");
});

test("a sign-in AWS does not start says why on the row, in the page's words", async () => {
  const page = await mounted();
  page.stand.refusal = {
    at: "/device_authorization",
    code: "invalid_request",
    status: 400,
  };
  await page.start();
  await vi.waitFor(() => {
    assert.match(page.text(), /AWS did not start the sign-in/u);
  });
  assert.doesNotMatch(page.text(), /Stop waiting/u);
  assert.deepEqual(page.tabs, []);
});

test("Stop waiting puts the code away, and Connect gives a new one", async () => {
  const page = await mounted();
  await page.start();
  await page.awsPage();
  await page.press("Stop waiting for the AWS sign-in");
  assert.ok(!page.text().includes(page.stand.userCode));
  await page.start();
  await page.awsPage();
  assert.equal(
    page.calls.filter((each) => each.functionId === START).length,
    2
  );
});

test("Reconnect shows a code on the row too, and approving it makes the account work again", async () => {
  const page = await mounted("signed out");
  const reconnect = page.reconnect();
  assert.equal(reconnect.querySelector("svg"), null);
  await act(async () => {
    reconnect.click();
    await Promise.resolve();
  });
  const link = await page.awsPage();
  assert.equal(link.getAttribute("href"), page.stand.link);
  assert.ok(page.text().includes(page.stand.userCode));
  page.stand.answer = "approve";
  await vi.waitFor(() => {
    assert.ok(!page.text().includes(page.stand.userCode));
    assert.doesNotMatch(page.text(), /Reconnect/u);
  });
  assert.deepEqual(page.tabs, []);
});
