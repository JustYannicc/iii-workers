// @vitest-environment happy-dom
// The dialog that asks before an account is removed says what else goes with it, asked as it opens;
// Remove waits for that answer and no longer, and works without one.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { test, vi } from "vitest";

import { answers, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { dialog, pressInDialog, pressInMenu } from "./one-dialog.ts";

const ID = "mail";
const COSTS = "connect::accounts::removal-costs";
const REMOVE = "connect::accounts::remove";
const MAILS = "This also cancels 3 planned mails.";
const SNOOZED = "2 snoozed conversations stay archived in Gmail.";
const UNKNOWN = "iii couldn't find out whether something planned goes with it.";

const openDialog = async (costs: () => object | Promise<object>) => {
  const reply = answers([]);
  const row = service(ID, "Mail", "sign_in");
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case COSTS: {
        return await costs();
      }
      case REMOVE: {
        return { account: "work", service: ID };
      }
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case "connect::services::list": {
        return { services: [{ ...row, accounts: ["work"] }] };
      }
      case "connect::accounts::list": {
        return {
          accounts: [
            {
              account: "work",
              connected_at: "2026-01-01T00:00:00Z",
              default: true,
              identity: { id: "1", name: "work" },
              labels: [],
              named: true,
              scopes: [],
              service: ID,
              services: [ID],
              sign_in_url: row.sign_in_url,
              status: "connected",
            },
          ],
        };
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client);
  searchList(page.container).find("Mail");
  await vi.waitFor(() => {
    assert.equal(page.button("More for work").disabled, false);
  });
  await pressInMenu(page.press, "work", "Remove");
  const asked = (id: string) =>
    client.calls.flatMap((each) =>
      each.functionId === id ? [each.payload] : []
    );
  return { asked };
};

const removeButton = () => {
  const found = [...dialog().querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Remove"
  );
  assert.ok(found);
  return found;
};
const answered = async () => {
  await vi.waitFor(() => {
    assert.equal(removeButton().disabled, false);
  });
};

const status = () => {
  const region = dialog().querySelector("[aria-live]");
  assert.ok(region);
  return region;
};
const lines = () =>
  [...dialog().querySelectorAll("p")].map(({ textContent }) => textContent);

test("the dialog opens at once with its text, and Remove waits for the line below it", async () => {
  const answer = Promise.withResolvers<object>();
  const { asked } = await openDialog(async () => await answer.promise);
  const [today, ...more] = lines();
  assert.match(today ?? "", /^This deletes the account/u);
  assert.deepEqual(more, []);
  assert.equal(removeButton().disabled, true);
  // Told to a screen reader alone, in a region that was there before and stays.
  const region = status();
  assert.equal(region.textContent, "Checking what else goes with it.");
  assert.equal(region.className, "sr-only");
  answer.resolve({ complete: true, says: [MAILS, SNOOZED] });
  await answered();
  assert.deepEqual(lines(), [today, `${MAILS} ${SNOOZED}`]);
  assert.equal(status(), region);
  assert.equal(region.textContent, `${MAILS} ${SNOOZED}`);
  assert.equal(region.className, "");
  assert.deepEqual(asked(COSTS), [{ account: "work", service: ID }]);
  assert.deepEqual(asked(REMOVE), []);
  await pressInDialog("Remove");
  assert.deepEqual(asked(REMOVE), [{ account: "work", service: ID }]);
});

test("it says that the next account can take this one's place, where connect says so", async () => {
  const place = "The next Mail account you add can take its place.";
  await openDialog(() => ({ complete: true, says: [place] }));
  await answered();
  assert.equal(lines()[1], place);
});

test("nothing planned adds no line", async () => {
  await openDialog(() => ({ complete: true, says: [] }));
  await answered();
  assert.equal(lines().length, 1);
  assert.equal(status().textContent, "");
});

test("what one service said stays beside what another did not", async () => {
  await openDialog(() => ({ complete: false, says: [MAILS] }));
  await answered();
  assert.equal(lines()[1], `${MAILS} ${UNKNOWN}`);
});

test("without an answer Remove works after three seconds, and the dialog says iii couldn't find out", async () => {
  const { asked } = await openDialog(
    async () => await Promise.withResolvers<object>().promise
  );
  const opened = performance.now();
  await vi.waitFor(
    () => {
      assert.equal(removeButton().disabled, false);
    },
    { timeout: 4000 }
  );
  assert.ok(performance.now() - opened < 3500);
  assert.equal(lines()[1], UNKNOWN);
  await pressInDialog("Remove");
  assert.equal(asked(REMOVE).length, 1);
});
