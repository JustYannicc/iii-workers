// @vitest-environment happy-dom
// A key that was replaced and then lost: the row says what happened, and the form for a new one
// opens from there with the link to where it is made, at the account's own address.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { credentialsPhrases } from "../../src/phrases/credentials.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

test("the row of a lost key says so, and leads to where a new one is made", async () => {
  // As connect says it, with the service's name filled in.
  const reason = credentialsPhrases["credentials.key-renewal-lost"].replace(
    "{{service}}",
    "GitLab"
  );
  const forge = {
    ...service("gitlab", "GitLab", "key"),
    connecting: {
      key_from: { how: "Create it.", url: "https://{site}/-/tokens?name=iii" },
    },
    site: "GitLab address",
  };
  const { key_unchecked: _unchecked, ...account } = keyAccount("gitlab");
  const reply = answers([{ worker: "gitlab", needs: ["account"] }]);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return { services: [forge] };
    }
    if (id === "connect::accounts::list") {
      return {
        accounts: [
          {
            ...account,
            reason,
            site: "gitlab.example.com",
            status: "needs_sign_in",
          },
        ],
      };
    }
    return reply(id, payload);
  });
  const { container } = await mountConnections(client);
  await vi.waitFor(() => {
    assert.match(container.textContent, /lost before it could be saved/u);
  });
  assert.doesNotMatch(container.textContent, /Connected as/u);
  const open = [...container.querySelectorAll("button")].find((each) =>
    /Reconnect|new key|Sign in again/iu.test(
      each.getAttribute("aria-label") ?? each.textContent
    )
  );
  assert.ok(open, container.textContent);
  await act(async () => {
    open.click();
    await Promise.resolve();
  });
  const links = [...document.querySelectorAll("a")].map(({ href }) => href);
  assert.ok(
    links.includes("https://gitlab.example.com/-/tokens?name=iii"),
    links.join(" ")
  );
});

test("while it is not known what became of the key the row says so, and is no error", async () => {
  const { key_unchecked: _unchecked, ...account } = keyAccount("gitlab");
  const reply = answers([{ worker: "gitlab", needs: ["account"] }]);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("gitlab", "GitLab", "key")] };
    }
    if (id === "connect::accounts::list") {
      return {
        accounts: [
          {
            ...account,
            last_error: "GitLab was asked for a new key.",
            proof: "proved",
            proved_at: "2026-02-20T12:00:00Z",
            trouble: "key_replacing",
          },
        ],
      };
    }
    return reply(id, payload);
  });
  const { container } = await mountConnections(client);
  await vi.waitFor(() => {
    assert.match(
      container.textContent,
      /iii is replacing this key at GitLab and doesn't know yet/u
    );
  });
  const row = [...container.querySelectorAll("li")].find((each) =>
    each.textContent.includes("iii is replacing")
  );
  assert.ok(row);
  assert.doesNotMatch(row.textContent, /Error|Needs attention|was asked for/u);
});
