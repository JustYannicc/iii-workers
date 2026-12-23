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
import { codeSignInLive } from "../../src/code-sign-in.ts";
import {
  accountAttempt,
  codeSignIn,
  NameTaken,
  NotOwner,
  SignInFailed,
  UnknownService,
} from "../../src/contracts.ts";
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

const mounted = async (before: "new" | "signed out" | "connected" = "new") => {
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
  if (before !== "new") {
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
    if (before === "signed out") {
      world.changeAccount("aws", account, (record) => ({
        ...record,
        status: "needs_sign_in",
      }));
    }
  }
  /** What a test holds back: connect's memory of an attempt, and each start's answer in turn. */
  const starts: Promise<undefined>[] = [];
  const held = { forgotten: false, starts, unread: false };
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
        if (held.unread) {
          throw new Error("not answered");
        }
        return await value(listAccountsLive.handler({}));
      }
      case accountAttempt.id: {
        // Answered once it has ended, so no test waits out the page's pause between two reads.
        return held.forgotten
          ? { service: "", state: "gone" }
          : await ended(readAttempt(payload));
      }
      case START: {
        const answer = await value(codeSignInLive.handler(readStart(payload)));
        await held.starts.shift();
        return answer;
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
    if (before === "signed out") {
      reconnect();
    } else {
      page.button(before === "new" ? "Connect AWS" : "Add another AWS account");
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
  return { ...page, awsPage, held, reconnect, stand, start, text };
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
  // A sign-in in a tab offers it, to open that tab again. Here the code is still on the row.
  assert.doesNotMatch(page.text(), /Try again/u);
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
  assert.equal(field("region").value, "Ireland (eu-west-1)");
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

test("connect's own reason has time to come: the page waits longer than both calls to AWS may take", async () => {
  const page = await mounted();
  await page.start();
  await page.awsPage();
  const at = page.calls.findIndex((each) => each.functionId === START);
  assert.ok((page.timeouts[at] ?? 0) > 60_000, String(page.timeouts[at]));
});

test("after Stop waiting a new start shows its own code, and the stopped one's late answer nothing", async () => {
  const page = await mounted();
  const late = Promise.withResolvers<undefined>();
  const next = Promise.withResolvers<undefined>();
  page.held.starts.push(late.promise, next.promise);
  const asked = async (count: number) => {
    await vi.waitFor(() => {
      assert.equal(page.stand.startUrls.length, count);
    });
  };
  page.stand.userCode = "LATE-0001";
  await page.start();
  await asked(1);
  await page.press("Stop waiting for the AWS sign-in");
  page.stand.userCode = "NEXT-0002";
  await page.start();
  await asked(2);
  // The stopped start is answered first, while the new one still waits for its code.
  await act(async () => {
    late.resolve(undefined);
    await late.promise;
    next.resolve(undefined);
  });
  await page.awsPage();
  assert.match(page.text(), /NEXT-0002/u);
  const said = [...page.said.values()].join("\n");
  assert.match(said, /shows the code NEXT-0002/u);
  assert.doesNotMatch(said, /LATE-0001/u);
});

test("a sign-in connect no longer knows says it ran out, for a new account and one that needed it", async () => {
  const fresh = await mounted();
  fresh.held.forgotten = true;
  await fresh.start();
  await vi.waitFor(() => {
    assert.match(fresh.text(), /sign-in expired before it was finished/u);
  });
  const signedOut = await mounted("signed out");
  signedOut.held.forgotten = true;
  await act(async () => {
    signedOut.reconnect().click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.match(signedOut.text(), /sign-in expired before it was finished/u);
  });
});

test("a sign-in connect no longer knows is said even when the account cannot be read", async () => {
  const page = await mounted();
  page.held.forgotten = true;
  page.held.unread = true;
  await page.start();
  await vi.waitFor(() => {
    assert.match(page.text(), /couldn't check the account\. Reload the page/u);
  });
});

test("a renewal of a working account that connect no longer knows says so, never silently", async () => {
  const page = await mounted("connected");
  page.held.forgotten = true;
  const more = [...page.container.querySelectorAll("button")].find((each) =>
    /^More for .* at AWS$/u.test(each.getAttribute("aria-label") ?? "")
  );
  assert.ok(more);
  await act(async () => {
    more.click();
    await Promise.resolve();
  });
  const again = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((each) => each.textContent === "Reconnect");
  assert.ok(again);
  await act(async () => {
    again.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.match(page.text(), /iii lost track of this AWS sign-in/u);
  });
});

test("Connect while a code is shown replaces it with a new one", async () => {
  const page = await mounted();
  await page.start();
  await page.awsPage();
  page.stand.userCode = "NEXT-0002";
  await page.start();
  await vi.waitFor(() => {
    assert.match(page.text(), /NEXT-0002/u);
  });
});
