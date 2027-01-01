// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { mcpAccountsList, mcpAccountsChanged } from "../../src/contracts.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import {
  choose,
  click,
  dialog,
  dialogIsOpen,
  findButton,
  pressIn,
} from "./flow-dom.ts";
import {
  ADD,
  BUTTON,
  DISMISS,
  REMOVE,
  address,
  draw,
  host,
  proposal,
  row,
  server,
  signIn,
} from "./server-page.ts";
import type { World } from "./server-page.ts";

test("proposals quote plain text, outside titles, links and announcements, with the whole reason one press away", async () => {
  const why = `<img src=x> [read](https://mcp.example.com)\n\u202E\u200B${"x".repeat(210)} end`;
  const page = await draw({
    proposed: [{ ...proposal, by: "Notes\nagent", name: "Pro\u2066ject", why }],
  });
  const line = page.button(`Connect ${host}`).closest("li");
  assert.ok(line);
  assert.equal(line.querySelector("h3")?.textContent, host);
  assert.ok(line.textContent.includes(address));
  assert.ok(
    line.textContent.includes(
      'Notes agent calls it "Project" and says: "<img src=x> [read]'
    )
  );
  assert.doesNotMatch(line.textContent, /\n|\u202E|\u200B|\u2066| end/u);
  assert.equal(
    line.querySelectorAll('a, img[src="x"], [aria-label*="Project"]').length,
    0
  );
  assert.doesNotMatch(page.region(), /Project/u);
  await pressIn(line, "Show more");
  assert.match(line.textContent, / end"/u);
});

test("without permission to add, all ten proposals still have Dismiss", async () => {
  const proposed = Array.from({ length: 10 }, (_, n) => ({
    ...proposal,
    id: `6db99910-e8ea-4268-99f6-975429eddb0${n}`,
    address: `${address}/${n}`,
  }));
  const { container } = await draw({ disabled: true, proposed });
  assert.equal(findButton(container, BUTTON), undefined);
  assert.equal(findButton(container, `Connect ${host}`), undefined);
  assert.equal(
    container.querySelectorAll('[aria-label^="Dismiss mcp."]').length,
    10
  );
  assert.match(container.textContent, /An agent calls it/u);
});

test("two panes send the proposal id and the current console once, without the address", async () => {
  const answer = Promise.withResolvers<unknown>();
  const world: World = {
    proposed: [proposal],
    write: async () => await answer.promise,
  };
  const page = await draw(world);
  const other = await mountConnections(page.client);
  const button = page.button(`Connect ${host}`);
  await act(async () => {
    button.click();
    button.click();
    await Promise.resolve();
  });
  assert.equal(other.button(`Connect ${host}`).disabled, true);
  assert.equal(other.button(`Dismiss ${host}`).disabled, true);
  assert.deepEqual(page.callsFor(ADD), [
    { proposal: proposal.id, console: "https://console.example.com/" },
  ]);
  assert.deepEqual(page.tabs, []);
  world.manual = [row];
  world.proposed = [];
  await act(async () => {
    answer.resolve({ next: "none", server });
    await answer.promise;
  });
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /Added\. It needs no sign-in\./u);
    for (const pane of [page, other]) {
      assert.equal(findButton(pane.container, `Dismiss ${host}`), undefined);
      assert.match(pane.container.textContent, /example-com-1/u);
    }
  });
});

test("a changed proposal stays refused at its row", async () => {
  const page = await draw({
    proposed: [proposal],
    write: (id) => {
      throw typedFailure(id, {
        _tag: "McpServerRefused",
        code: "changed",
        reason: "private details",
      });
    },
  });
  await page.press(`Connect ${host}`);
  await vi.waitFor(() => {
    assert.match(
      page.button(`Dismiss ${host}`).closest("li")?.textContent ?? "",
      /Something changed in the meantime\. Look at it again, then press Connect\./u
    );
    assert.equal(dialogIsOpen(), false);
  });
});

test.each([true, false])(
  "Dismiss waits for the list, announces the host and moves focus (next row: %s)",
  async (next) => {
    const second = {
      ...proposal,
      id: "6db99910-e8ea-4268-99f6-975429eddb04",
      address: `${address}/other`,
    };
    const remaining = next ? [second] : [];
    const world: World = {
      proposed: [proposal, ...remaining],
      write: () => {
        world.proposed = remaining;
        return { dismissed: true };
      },
    };
    const page = await draw(world);
    const dismiss = page.button(`Dismiss ${host}`);
    act(() => {
      dismiss.focus();
    });
    await click(dismiss);
    assert.deepEqual(page.callsFor(DISMISS), [{ proposal: proposal.id }]);
    await vi.waitFor(() => {
      assert.equal(dismiss.isConnected, false);
      assert.equal(page.region(), `Dismissed ${host}.`);
      if (next) {
        assert.ok(document.activeElement === page.button(`Connect ${host}`));
      } else {
        assert.equal(document.activeElement?.textContent, "Needs you");
      }
    });
  }
);

test("Remove on a server added here sends the revision shown, even when there is no sign-in", async () => {
  const world: World = {
    manual: [{ ...row, asks_every_time: true }],
    write: () => {
      world.manual = [];
      return { removed: true };
    },
  };
  const page = await draw(world);
  const title = page.container.querySelector("section h3");
  assert.equal(title?.textContent, host);
  assert.equal(title?.parentElement?.textContent.includes(server), true);
  assert.match(
    page.container.textContent,
    /Agents ask you every time they use it\./u
  );
  await choose(page.container, server, "Remove");
  assert.ok(
    dialog().textContent.includes(
      `This signs ${host} out and removes it here. Agents can't use it any more.`
    )
  );
  await pressIn(dialog(), "Remove");
  assert.deepEqual(page.callsFor(REMOVE), [{ server, revision: row.revision }]);
  assert.deepEqual(page.callsFor("connect::mcp-accounts::manage"), []);
  assert.doesNotMatch(page.container.textContent, /example-com-1/u);
});

test("a row makes no promise without asks_every_time and a failed read takes neither kind of row away", async () => {
  const world: World = {
    proposed: [{ ...proposal, address: `${address}/other` }],
    manual: [row],
  };
  const page = await draw(world);
  assert.doesNotMatch(page.container.textContent, /ask you every time/u);
  world.unavailable = true;
  await act(async () => {
    await page.fire(mcpAccountsChanged.id, {});
  });
  await vi.waitFor(() => {
    assert.match(page.container.textContent, /Couldn't check MCP accounts/u);
    assert.match(page.container.textContent, /example-com-1/u);
    assert.equal(page.button(`Connect ${host}`).disabled, true);
    assert.equal(page.button(`Dismiss ${host}`).disabled, true);
    assert.equal(page.button(BUTTON).disabled, true);
  });
});

test("Add a server stays below every tab during a search and on an empty page", async () => {
  const page = await draw();
  searchList(page.container).find("no match");
  const tabs = page.container.querySelectorAll<HTMLElement>('[role="tab"]');
  assert.ok(tabs.length > 1);
  for (const tab of tabs) {
    act(() => {
      tab.click();
    });
    assert.equal(page.button(BUTTON).disabled, false);
  }
  const empty = await draw({ empty: true });
  assert.match(empty.container.textContent, /Nothing to connect yet/u);
  assert.equal(empty.button(BUTTON).disabled, false);
  await empty.press(BUTTON);
  await vi.waitFor(() => {
    assert.ok(document.activeElement === dialog().querySelector("input"));
  });
});

test("even a fresh proposal cannot be acted on while the other lists are the last visit's", async () => {
  const world: World = { proposed: [proposal], manual: [row] };
  const page = await draw(world);
  const hold = Promise.withResolvers<null>();
  world.held = hold.promise;
  await page.reload();
  await vi.waitFor(() => {
    assert.equal(page.button(BUTTON).disabled, true);
    assert.equal(page.button(`Connect ${host}`).disabled, true);
    assert.equal(page.button(`Dismiss ${host}`).disabled, true);
  });
  await act(async () => {
    hold.resolve(null);
    await hold.promise;
  });
  await vi.waitFor(() => {
    assert.equal(page.button(BUTTON).disabled, false);
  });
});

test("no event payload can add, dismiss, remove, change what is listed or open a tab", async () => {
  const page = await draw({ proposed: [proposal] });
  const before = page.calls.length;
  const sources = new Set(page.client.observers.map(({ source }) => source));
  assert.ok(sources.has(mcpAccountsChanged.id));
  await act(async () => {
    await Promise.all(
      [...sources].map(async (source) => {
        await page.fire(source, {
          ...signIn,
          address,
          proposal: proposal.id,
          manual: [row],
          proposed: [],
          revision: row.revision,
          action: "add",
        });
      })
    );
  });
  await vi.waitFor(() => {
    assert.ok(page.callsFor(mcpAccountsList.id).length > 1);
  });
  const reads = new Set(
    page.calls.slice(0, before).map(({ functionId }) => functionId)
  );
  for (const { functionId } of page.calls.slice(before)) {
    assert.ok(reads.has(functionId), functionId);
  }
  page.button(`Connect ${host}`);
  assert.doesNotMatch(page.container.textContent, /example-com-1/u);
  assert.deepEqual(page.tabs, []);
  assert.equal(dialogIsOpen(), false);
});

test("a refusal is still readable when the proposal disappeared before the press arrived", async () => {
  const world: World = {
    proposed: [proposal],
    write: (id) => {
      world.proposed = [];
      throw typedFailure(id, {
        _tag: "McpServerRefused",
        code: "changed",
        reason: "private details",
      });
    },
  };
  const page = await draw(world);
  await page.press(`Connect ${host}`);
  await vi.waitFor(() => {
    assert.equal(findButton(page.container, `Connect ${host}`), undefined);
    assert.match(
      page.container.textContent,
      /Something changed in the meantime/u
    );
    assert.doesNotMatch(page.container.textContent, /private details/u);
  });
});
