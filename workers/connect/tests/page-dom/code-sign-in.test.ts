// @vitest-environment happy-dom
// The AWS stand-in is on another loopback port, which happy-dom's fetch would refuse as a page's.
// @vitest-environment-options { "settings": { "fetch": { "disableSameOriginPolicy": true } } }
// AWS's sign-in from its Connections row, on connect's own handlers and the AWS stand-in: the code
// and AWS's page are in the dialog, no tab of connect's opens, and every ending is said there.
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
import {
  dialogNow,
  dialogText,
  pressInDialog,
  pressInMenu,
} from "./one-dialog.ts";

const readStart = Schema.decodeUnknownSync(codeSignIn.input);
const readAttempt = Schema.decodeUnknownSync(accountAttempt.input);
const sendFailure = Schema.encodeUnknownSync(
  Schema.Union([UnknownService, NotOwner, SignInFailed, NameTaken])
);

const START = codeSignIn.id;
const AWS_PAGE = `a[aria-label="Open AWS's page"]`;
const PORTAL = "example.awsapps.com";

/** The field a label of the open dialog names. */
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

/** The menu of AWS's account, beside those of the other services on the page. */
const moreFor = (container: HTMLElement): Element | undefined =>
  [...container.querySelectorAll("section")]
    .find((row) => row.querySelector("h3")?.textContent === "AWS")
    ?.querySelector('[aria-label^="More for"]') ?? undefined;

/** The dialog's link to AWS's own page, once it shows the code. */
const awsPage = async () =>
  await vi.waitFor(() => {
    const link = dialogNow()?.querySelector<HTMLAnchorElement>(AWS_PAGE);
    assert.ok(link, document.body.textContent);
    return link;
  });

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
  /** What a test holds back: connect's memory of an attempt, how one ended, each start's answer in turn. */
  const starts: Promise<undefined>[] = [];
  const ending = Promise.resolve<undefined>(undefined);
  const held = { ending, forgotten: false, starts, unread: false };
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
        await held.ending;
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
  await vi.waitFor(() => {
    page.button("Add account for AWS");
    assert.equal(moreFor(page.container) === undefined, before === "new");
  });
  const text = () => searchList(page.container).list()?.textContent ?? "";
  /** Fills the dialog the row opens and starts the sign-in. */
  const start = async () => {
    await page.press("Add account for AWS");
    type("portal", PORTAL);
    type("region", "eu-west-1");
    await submit();
  };
  return { ...page, held, stand, start, text };
};

/** The one button of the account that needs its person. */
const signInLabel = (container: HTMLElement) => {
  const label = container
    .querySelector('[aria-label^="Sign in again: "]')
    ?.getAttribute("aria-label");
  assert.ok(label !== null && label !== undefined, container.textContent);
  return label;
};

const NOT_NOW = /AWS did not start the sign-in/u;

test("AWS's code and page are in the dialog, no tab of connect's opens, and approving saves it, never called connected while nothing checked it", async () => {
  const page = await mounted();
  await page.start();
  const link = await awsPage();
  assert.equal(link.getAttribute("href"), page.stand.link);
  assert.match(link.rel, /noopener/u);
  assert.match(link.textContent, /Open AWS's page/u);
  assert.ok(dialogText().includes(page.stand.userCode));
  assert.match(dialogText(), /check that it shows this code and approve/u);
  assert.deepEqual(page.tabs, []);
  // A sign-in in a tab offers it, to open that tab again. Here there is none.
  assert.doesNotMatch(dialogText(), /Try again/u);
  page.stand.answer = "approve";
  await vi.waitFor(() => {
    assert.match(dialogText(), /Sign-in saved/u);
    assert.match(dialogText(), /Nothing here can check this account yet/u);
  });
  assert.ok(!document.body.textContent.includes(page.stand.userCode));
  assert.deepEqual(page.tabs, []);
});

test("a declined sign-in says so in the dialog, and what was typed is still there to try again", async () => {
  const page = await mounted();
  await page.start();
  await awsPage();
  page.stand.answer = "decline";
  await vi.waitFor(() => {
    assert.match(dialogText(), /access was declined at AWS/u);
  });
  assert.equal(document.querySelector(AWS_PAGE), null);
  assert.equal(field("portal").value, PORTAL);
  assert.equal(field("region").value, "Europe (Ireland) eu-west-1");
  page.stand.answer = "hold";
  await submit();
  await awsPage();
  const [first, second] = page.calls.flatMap(({ functionId, payload }) =>
    functionId === START ? [payload] : []
  );
  assert.deepEqual(second, first);
});

for (const before of ["new", "signed out"] as const) {
  test(`a code that ran out says so in the dialog, and Sign in gives a new one, for ${before === "new" ? "a new account, with what was typed" : "one signed out"}`, async () => {
    const page = await mounted(before);
    const ending = Promise.withResolvers<undefined>();
    page.held.ending = ending.promise;
    page.stand.expiresInSeconds = 0.2;
    await (before === "new"
      ? page.start()
      : page.press(signInLabel(page.container)));
    await awsPage();
    page.stand.expiresInSeconds = 600;
    ending.resolve(undefined);
    await vi.waitFor(() => {
      assert.match(
        dialogText(),
        /The code ran out before it was approved at AWS\. Start AWS's sign-in again\./u
      );
    });
    assert.equal(document.querySelector(AWS_PAGE) === null, true);
    assert.ok(!document.body.textContent.includes(page.stand.userCode));
    if (before === "new") {
      assert.equal(field("portal").value, PORTAL);
      assert.equal(field("region").value, "Europe (Ireland) eu-west-1");
    }
    page.stand.userCode = "NEXT-0002";
    await pressInDialog("Sign in");
    await awsPage();
    assert.match(dialogText(), /NEXT-0002/u);
    assert.doesNotMatch(dialogText(), /ran out/u);
    const [first, second, ...more] = page.calls.flatMap(
      ({ functionId, payload }) => (functionId === START ? [payload] : [])
    );
    assert.deepEqual(second, first);
    assert.deepEqual(more, []);
  });
}

test("an address that is no access portal is refused before anything is sent, and stays to correct", async () => {
  const page = await mounted();
  await page.press("Add account for AWS");
  type("portal", "https://example.com/elsewhere?x=1");
  await submit();
  assert.match(dialogText(), /Paste the access portal's start URL/u);
  assert.equal(field("portal").value, "https://example.com/elsewhere?x=1");
  assert.equal(
    page.calls.some((each) => each.functionId === START),
    false
  );
});

test("an address that names its region needs no other", async () => {
  const page = await mounted();
  await page.press("Add account for AWS");
  type("portal", "https://example.eu-west-1.portal.amazonaws.com");
  assert.equal(field("region").required, false);
  await submit();
  await awsPage();
});

test("a sign-in AWS does not start says why in the dialog, in the page's words", async () => {
  const page = await mounted();
  page.stand.refusal = {
    at: "/device_authorization",
    code: "invalid_request",
    status: 400,
  };
  await page.start();
  await vi.waitFor(() => {
    assert.match(dialogText(), NOT_NOW);
  });
  assert.equal(field("portal").value, PORTAL);
  assert.deepEqual(page.tabs, []);
});

test("Cancel puts the code away, and Add account gives a new one", async () => {
  const page = await mounted();
  await page.start();
  await awsPage();
  await pressInDialog("Cancel");
  assert.equal(dialogNow(), undefined);
  assert.ok(!document.body.textContent.includes(page.stand.userCode));
  await page.start();
  await awsPage();
  assert.equal(
    page.calls.filter((each) => each.functionId === START).length,
    2
  );
});

test("Sign in shows a code for the same account without asking its address, and approving it makes it work again", async () => {
  const page = await mounted("signed out");
  assert.match(page.text(), /Needs sign-in/u);
  await page.press(signInLabel(page.container));
  const link = await awsPage();
  assert.equal(link.getAttribute("href"), page.stand.link);
  assert.ok(dialogText().includes(page.stand.userCode));
  page.stand.answer = "approve";
  await vi.waitFor(() => {
    assert.ok(!document.body.textContent.includes(page.stand.userCode));
    assert.doesNotMatch(page.text(), /Needs sign-in/u);
    assert.match(page.text(), /Connected/u);
  });
  assert.deepEqual(page.tabs, []);
});

test("connect's own reason has time to come: the page waits longer than both calls to AWS may take", async () => {
  const page = await mounted();
  await page.start();
  await awsPage();
  const at = page.calls.findIndex((each) => each.functionId === START);
  assert.ok((page.timeouts[at] ?? 0) > 60_000, String(page.timeouts[at]));
});

test("after Cancel a new start shows its own code, and the cancelled one's late answer nothing", async () => {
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
  await pressInDialog("Cancel");
  page.stand.userCode = "NEXT-0002";
  await page.start();
  await asked(2);
  // The cancelled start is answered first, while the new one still waits for its code.
  await act(async () => {
    late.resolve(undefined);
    await late.promise;
    next.resolve(undefined);
  });
  await awsPage();
  assert.match(dialogText(), /NEXT-0002/u);
  const said = [...page.said.values()].join("\n");
  assert.match(said, /shows the code NEXT-0002/u);
  assert.doesNotMatch(said, /LATE-0001/u);
});

test("a sign-in connect no longer knows says it ran out, for a new account and one that needed it", async () => {
  const fresh = await mounted();
  fresh.held.forgotten = true;
  await fresh.start();
  await vi.waitFor(() => {
    assert.match(dialogText(), /sign-in expired before it was finished/u);
  });
  await pressInDialog("Cancel");
  const signedOut = await mounted("signed out");
  signedOut.held.forgotten = true;
  await signedOut.press(signInLabel(signedOut.container));
  await vi.waitFor(() => {
    assert.match(dialogText(), /sign-in expired before it was finished/u);
  });
});

test("a sign-in connect no longer knows is said even when the account cannot be read", async () => {
  const page = await mounted();
  page.held.forgotten = true;
  page.held.unread = true;
  await page.start();
  await vi.waitFor(() => {
    assert.match(dialogText(), /couldn't check the account\. Reload the page/u);
  });
});

test("a renewal of a working account that connect no longer knows says so, never silently", async () => {
  const page = await mounted("connected");
  page.held.forgotten = true;
  const more = moreFor(page.container);
  const account = more?.getAttribute("aria-label")?.slice("More for ".length);
  assert.ok(account !== undefined);
  await pressInMenu(page.press, account, "Sign in again");
  await vi.waitFor(() => {
    assert.match(dialogText(), /iii lost track of this AWS sign-in/u);
  });
});

for (const before of ["new", "signed out"] as const) {
  test(`after a reload with a code still open a sign-in starts afresh, for ${before === "new" ? "a new account" : "one signed out"}`, async () => {
    const page = await mounted(before);
    const begin = async () => {
      await (before === "new"
        ? page.start()
        : page.press(signInLabel(page.container)));
    };
    await begin();
    await awsPage();
    const asked = page.stand.startUrls.length;
    // The page is made anew: it knows nothing of the code it showed.
    await page.reload();
    assert.equal(dialogNow(), undefined);
    page.stand.userCode = "NEXT-0002";
    await vi.waitFor(() => {
      page.button("Add account for AWS");
      if (before === "signed out") {
        signInLabel(page.container);
      }
    });
    await begin();
    await awsPage();
    assert.match(dialogText(), /NEXT-0002/u);
    assert.equal(page.stand.startUrls.length, asked + 1);
    page.stand.answer = "approve";
    await vi.waitFor(() => {
      assert.match(page.text(), /Connected/u);
    });
  });
}

test("a new code takes the place of the one shown, and starts one sign-in more", async () => {
  const page = await mounted();
  await page.start();
  await awsPage();
  page.stand.userCode = "NEXT-0002";
  await pressInDialog("Get a new code");
  await vi.waitFor(() => {
    assert.match(dialogText(), /NEXT-0002/u);
  });
  assert.equal(page.stand.startUrls.length, 2);
});
