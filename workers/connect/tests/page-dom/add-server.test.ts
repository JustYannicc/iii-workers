// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { mcpAccountsList } from "../../src/contracts.ts";
import { mountConnections } from "./connections-page.ts";
import { buttonIn, dialog, dialogIsOpen, pressIn, type } from "./flow-dom.ts";
import {
  ADD,
  address,
  draw,
  host,
  pending,
  proposal,
  row,
  server,
  signIn,
} from "./server-page.ts";
import type { World } from "./server-page.ts";

test("an address starts no tab until Sign in, then the waiting step can open it again", async () => {
  const world: World = {
    empty: true,
    write: () => {
      world.manual = [pending];
      return signIn;
    },
  };
  const page = await draw(world);
  await page.enter();
  assert.deepEqual(page.callsFor(ADD), [
    { address, console: "https://console.example.com/" },
  ]);
  assert.equal(page.tabs.length, 0);
  assert.doesNotMatch(document.body.innerHTML, /state=private/u);
  await pressIn(dialog(), `Sign in at ${host}`);
  assert.match(dialog().textContent, /in the tab that opened/u);
  await pressIn(dialog(), "Open again");
  assert.deepEqual(
    page.tabs.map((tab) => tab.sent),
    [[signIn.authorize_url], [signIn.authorize_url]]
  );
  assert.equal(page.callsFor(ADD).length, 1);
});

test("the dialog names a typed server's host once it is added, not its address", async () => {
  const answer = Promise.withResolvers<unknown>();
  const page = await draw({ write: async () => await answer.promise });
  await page.enter();
  assert.ok(!dialog().textContent.includes(host));
  await act(async () => {
    answer.resolve({ next: "none", server });
    await answer.promise;
  });
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /Added\. It needs no sign-in\./u);
  });
  assert.ok(dialog().textContent.includes(host));
  assert.ok(!dialog().textContent.includes(address));
});

test.each([
  ["javascript", "void(0)"].join(":"),
  "http://mcp.example.com/authorize",
])("a sign-in at %s cannot start", async (url) => {
  const page = await draw({
    manual: [pending],
    write: () => ({ ...signIn, authorize_url: url }),
  });
  await page.enter();
  assert.match(dialog().textContent, /sign-in couldn't be started/u);
  assert.equal(page.tabs.length, 0);
  assert.equal(dialog().querySelector("a"), null);
});

test("a server that needs a key opens its own settings", async () => {
  const page = await draw({ write: () => ({ next: "needs_key", server }) });
  await page.enter();
  assert.ok(
    dialog().textContent.includes(
      "Added, but it needs a key. Put it in on its settings."
    )
  );
  await pressIn(dialog(), `Open settings for ${server}`);
  assert.deepEqual(page.opened, [
    { context: { server }, pageId: "mcp-client-servers" },
  ]);
});

test("closing a slow addition lets the list show its answer", async () => {
  const answer = Promise.withResolvers<unknown>();
  const world: World = { empty: true, write: async () => await answer.promise };
  const page = await draw(world);
  await page.enter();
  assert.equal(buttonIn(dialog(), "Adding…").disabled, true);
  await pressIn(dialog(), "Close");
  world.manual = [row];
  await act(async () => {
    answer.resolve({ next: "none", server });
    await answer.promise;
  });
  await vi.waitFor(() => {
    assert.match(page.container.textContent, /example-com-1/u);
    assert.equal(dialogIsOpen(), false);
  });
  assert.equal(page.callsFor(ADD).length, 1);
});

test.each([
  [
    "address_invalid",
    "That isn't an address. It looks like https://mcp.example.com/mcp.",
  ],
  // check-public: allow-next-line the period ends the sentence after the scheme
  ["not_https", "The address has to start with https://."],
  [
    "private_address",
    "That address is inside a private network. Only public ones can be added here.",
  ],
  ["key_in_address", "There's a key in that address. Add it without the key."],
  [
    "known_service",
    "This service has its own place on this page. Connect it there.",
  ],
  ["already_there", "This server is already in the list."],
  ["name_taken", "Another server already uses the name this one would get."],
  ["guard_missing", "Servers can't be added here yet."],
  ["not_yet", "Adding servers isn't switched on here."],
  [
    "guard_refused",
    "There's already a rule for this server, so it can't be added here.",
  ],
  ["cant_check", "Can't check this right now. Try again in a moment."],
  [
    "changed",
    "Something changed in the meantime. Look at it again, then try once more.",
  ],
  ["not_added", "It wasn't added. Nothing was changed."],
  ["unknown_code", "That didn't go through. Try again in a moment."],
  [
    "no_answer",
    "Couldn't tell whether it was added. Look at the list in a moment.",
  ],
] as const)(
  "the field keeps its address and explains %s without quoting the refusal",
  async (code, expected) => {
    const page = await draw({
      write: (id) => {
        if (code === "no_answer") {
          throw new Error("private details");
        }
        throw typedFailure(id, {
          _tag: "McpServerRefused",
          code,
          reason: "private details",
          service: "notes",
        });
      },
    });
    const field = await page.enter();
    const hint = field.getAttribute("aria-describedby");
    assert.ok(hint !== null);
    await vi.waitFor(() => {
      assert.equal(
        document.querySelector(`[id="${hint}"]`)?.querySelector("[role=alert]")
          ?.textContent,
        expected
      );
    });
    assert.equal(field.value, address);
    assert.doesNotMatch(dialog().textContent, /private details/u);
    assert.equal(page.callsFor(ADD).length, 1);
    assert.equal(page.callsFor(mcpAccountsList.id).length, 2);
    if (code === "known_service") {
      await pressIn(dialog(), "Show service");
      await vi.waitFor(() => {
        assert.match(document.activeElement?.textContent ?? "", /^Notes/u);
      });
    } else {
      type(field, `${address}/other`);
      assert.equal(dialog().querySelectorAll("[role=alert]").length, 0);
    }
  }
);

test("the address, the proposal and the sign-in and server names keep their ASCII host", async () => {
  const ascii = "xn--bcher-kva.example.com";
  const at = `https://${ascii}/notes/whole/path`;
  const page = await draw({
    proposed: [{ ...proposal, address: at, host: ascii }],
    manual: [
      { ...row, host: ascii, server: "example-com-2" },
      { ...pending, host: ascii },
    ],
    write: () => ({ ...signIn, authorize_url: `https://${ascii}/authorize` }),
  });
  const line = page.button(`Connect ${ascii}`).closest("li");
  assert.equal(line?.querySelector("h3")?.textContent, ascii);
  assert.ok(line?.textContent.includes(at));
  assert.equal(page.container.querySelector("section h3")?.textContent, ascii);
  await page.enter();
  buttonIn(dialog(), `Sign in at ${ascii}`);
  assert.doesNotMatch(document.body.textContent, /bücher/u);
});

test("a partial add shows what is left to do on the manual row", async () => {
  const world: World = {
    empty: true,
    write: (id) => {
      world.manual = [
        { ...row, approved: false, state: "unapproved", actions: [] },
      ];
      throw typedFailure(id, {
        _tag: "McpServerRefused",
        code: "incomplete",
        reason: "private details",
      });
    },
  };
  const page = await draw(world);
  await page.enter();
  assert.equal(
    dialog().querySelector("[role=alert]")?.textContent,
    "It stopped halfway. Look for the server in the list to finish adding it or remove it."
  );
  assert.doesNotMatch(
    dialog().textContent,
    /private details|Nothing was changed/u
  );
  await pressIn(dialog(), "Cancel");
  assert.match(
    page.container.textContent,
    /Approve it in its settings before connecting/u
  );
  assert.equal(page.button(`Open settings for ${server}`).disabled, false);
  assert.equal(page.callsFor(ADD).length, 1);
});

test("a pending sign-in can be continued from a second pane without adding again", async () => {
  const world: World = {
    write: () => {
      world.manual = [
        {
          ...row,
          auth: "oauth",
          state: "sign_in_again",
          actions: ["sign_out"],
          pending: true,
        },
      ];
      return signIn;
    },
  };
  const page = await draw(world);
  const other = await mountConnections(page.client);
  await page.enter();
  await pressIn(dialog(), `Sign in at ${host}`);
  await pressIn(dialog(), "Done");
  await vi.waitFor(() => {
    assert.equal(other.button("Open again").disabled, false);
  });
  assert.equal(page.tabs.length, 1);
  assert.equal(other.tabs.length, 0);
  await other.press("Open again");
  assert.deepEqual(other.tabs[0]?.sent, [signIn.authorize_url]);
  assert.equal(page.callsFor(ADD).length, 1);
});
