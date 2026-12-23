// @vitest-environment happy-dom
// The OAuth app form on the Connections page, rendered with React in a DOM: the client secret is
// read from its field once and the field blanked in the same tick, whether the form refuses, saves
// or goes because the app was set in another tab, and nothing React keeps (a component's state or
// props, the root's) ever reaches what was pasted. The kit's Button and Input are drawn here as
// plain elements; the secret's field is the form's own.
import assert from "node:assert/strict";

import * as Predicate from "effect/Predicate";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { AppForm, AppNeeded, firstAppName } from "../../ui/src/app-needed.tsx";
import type {
  AppFormControls,
  AppInput,
  ControlButtonProps,
  ControlInputProps,
  ControlSiteProps,
} from "../../ui/src/app-needed.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import type { OAuthApp, SuiteRow } from "../../ui/src/suites.ts";

declare global {
  // React's switch for act() outside a test library.
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MARKER = "zd-pasted-secret-7f3a";

const PlainButton = ({ children, type, onClick }: ControlButtonProps) =>
  createElement("button", { onClick, type }, children);

const PlainInput = ({
  disabled,
  id,
  onChange,
  placeholder,
  value,
}: ControlInputProps) =>
  createElement("input", { disabled, id, onChange, placeholder, value });

const PlainSite = ({ id, label, onChange, value }: ControlSiteProps) =>
  createElement(
    "div",
    null,
    createElement("label", { htmlFor: id }, label),
    createElement(PlainInput, {
      id,
      onChange: (event) => {
        onChange(event.currentTarget.value);
      },
      value,
    })
  );

const controls: AppFormControls = {
  Button: PlainButton,
  Input: PlainInput,
  SiteField: PlainSite,
};

const zendesk = (() => {
  const found = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === "zendesk"
  );
  assert.ok(found, "the sample has a zendesk suite");
  return found;
})();

/** The suite while the instance has no app for it. */
const needing: SuiteRow = {
  ...zendesk,
  needsApp: { redirect: "https://engine.example.com:3111/connect/callback" },
};

/** The same suite once its app is set (here, or in another tab). */
const { needsApp: _given, ...served } = needing;

/** Types into a field as a person does: the browser's own setter, then the input event. */
const type = (field: HTMLInputElement, text: string) => {
  // React watches a field's own `value`; the prototype's setter is the one typing goes through.
  const native:
    | { readonly set?: (this: HTMLInputElement, next: string) => void }
    | undefined = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  );
  assert.ok(native?.set, "the DOM has an input value setter");
  native.set.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

/** What React keeps for a root: the fiber tree, from its container's key, with every fiber's state, props and alternate. */
const fibersReach = (container: HTMLElement, needle: string) => {
  const root = Object.entries(container).find(([key]) =>
    key.startsWith("__reactContainer$")
  );
  assert.ok(root !== undefined, "the container carries its root fiber");
  const left: unknown[] = [root[1]];
  const seen = new Set<object>();
  let walked = 0;
  for (let value = left.pop(); left.length > 0 || value !== undefined;) {
    if (Predicate.isString(value) && value.includes(needle)) {
      return { reached: true, walked };
    }
    // A DOM node is the page, asserted on its own; React's own objects are what is walked.
    if (
      Predicate.isObjectKeyword(value) &&
      !(value instanceof Node) &&
      !seen.has(value)
    ) {
      seen.add(value);
      walked += 1;
      const inside: Iterable<unknown> =
        value instanceof Map || value instanceof Set
          ? value.entries()
          : Object.values(value);
      for (const part of inside) {
        left.push(part);
      }
    }
    value = left.pop();
  }
  return { reached: false, walked };
};

const render = (suite: SuiteRow, idleMs?: number, client?: OAuthApp) => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const saved: AppInput[] = [];
  const draw = (next: SuiteRow) => {
    const props: Parameters<typeof AppNeeded>[0] = {
      controls,
      onSave: async (given: AppInput) => {
        saved.push(given);
        await Promise.resolve();
      },
      suite: next,
    };
    if (idleMs !== undefined) {
      props.idleMs = idleMs;
    }
    act(() => {
      root.render(
        client === undefined
          ? createElement(AppNeeded, props)
          : createElement(AppForm, {
              controls,
              client,
              name: next.name,
              needs: client.redirects,
              onSave: props.onSave,
            })
      );
    });
  };
  draw(suite);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  const field = (label: string) => {
    const found = [...container.querySelectorAll("label")].find(
      (each) => each.textContent === label
    );
    assert.ok(found, `the form has a field labelled ${label}`);
    const input = container.querySelector(`[id="${found.htmlFor}"]`);
    assert.ok(input instanceof HTMLInputElement);
    return input;
  };
  const submit = async () => {
    const button = container.querySelector("button[type=submit]");
    assert.ok(button instanceof HTMLButtonElement);
    await act(async () => {
      button.click();
      await Promise.resolve();
    });
  };
  return { container, draw, field, saved, submit };
};

const existingClient: OAuthApp = {
  accounts: ["work"],
  clientId: "zd-work-client",
  isDefault: false,
  name: "Work",
  redirects: {
    from: { how: "Open the app settings.", url: "https://example.com/apps" },
    redirect: "https://engine.example.com/connect/callback",
  },
  ref: "app123",
  secretSet: false,
  usable: true,
};

/** Every input in the document holds something else. */
const nowhereInTheDom = (needle: string) =>
  [...document.querySelectorAll("input")].every(
    (each) => !each.value.includes(needle)
  );

test("a refusal here blanks the pasted secret, sends nothing, and no fiber holds it", async () => {
  const { container, field, saved, submit } = render(needing);
  const secret = field("Client secret");
  assert.equal(secret.type, "password");
  assert.equal(secret.autocomplete, "off");
  act(() => {
    type(secret, MARKER);
  });
  assert.equal(secret.value, MARKER, "the field took what was typed");

  await submit();

  assert.equal(saved.length, 0);
  assert.match(
    container.querySelector("[role=alert]")?.textContent ?? "",
    /client ID\. Then paste the client secret again\./u
  );
  assert.equal(secret.value, "");
  assert.ok(nowhereInTheDom(MARKER));
  const { reached, walked } = fibersReach(container, MARKER);
  assert.equal(reached, false, "React's tree holds the secret");
  assert.ok(walked > 50, `the walk went through React's tree (${walked})`);
});

test("a saved app hands the secret on once and blanks the field, and no fiber holds it", async () => {
  const { container, field, saved, submit } = render(needing);
  const secret = field("Client secret");
  act(() => {
    type(field("Client ID"), "zd-app");
    type(secret, MARKER);
  });

  await submit();

  assert.deepEqual(saved, [
    { clientId: "zd-app", name: "Zendesk", secret: MARKER },
  ]);
  assert.equal(secret.value, "");
  assert.equal(field("Client ID").value, "zd-app");
  assert.ok(nowhereInTheDom(MARKER));
  assert.equal(
    fibersReach(container, MARKER).reached,
    false,
    "React's tree holds the secret"
  );
  // The walk does find the client ID the form keeps so a failed save can be retried.
  act(() => {
    type(field("Client ID"), "zd-app-typed");
  });
  assert.equal(fibersReach(container, "zd-app-typed").reached, true);
});

test("a renamed client needs a name that follows the allowed characters", async () => {
  const { container, field, saved, submit } = render(
    zendesk,
    undefined,
    existingClient
  );
  const problem = () => container.querySelector("[role=alert]")?.textContent;
  act(() => {
    type(field("Client name"), "");
  });
  await submit();
  assert.equal(problem(), "Give this client a name.");

  act(() => {
    type(field("Client name"), "Work/");
  });
  await submit();
  assert.match(problem() ?? "", /Use 1–48 letters/u);
  assert.deepEqual(saved, []);
});

test("a first app is named for its service, in the characters connect takes", () => {
  assert.equal(firstAppName("Zoho People"), "Zoho People");
  assert.equal(firstAppName("Migros · Müsli"), "Migros  Msli");
  assert.equal(firstAppName("网易"), "App");
});

test("the form goes when the app is set in another tab, and takes the pasted secret with it", () => {
  const { container, draw, field, saved } = render(needing);
  const secret = field("Client secret");
  act(() => {
    type(secret, MARKER);
  });

  draw(served);

  assert.equal(container.querySelector("form"), null);
  assert.equal(secret.value, "", "the field that was shown is blank");
  assert.ok(nowhereInTheDom(MARKER));
  assert.equal(
    fibersReach(container, MARKER).reached,
    false,
    "React's tree holds the secret"
  );
  assert.equal(saved.length, 0);
});

/** The tab switched away from, as the browser tells the page. */
const hideTab = () => {
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

test("a pasted secret is blanked when the tab is hidden, and no fiber holds it", () => {
  const { container, field, saved } = render(needing);
  const secret = field("Client secret");
  act(() => {
    type(secret, MARKER);
  });

  hideTab();

  assert.equal(secret.value, "");
  assert.ok(nowhereInTheDom(MARKER));
  assert.equal(fibersReach(container, MARKER).reached, false);
  assert.equal(saved.length, 0);
});

test("a pasted secret left with nothing typed is blanked after a while", async () => {
  const { field } = render(needing, 50);
  const secret = field("Client secret");
  act(() => {
    type(secret, MARKER);
  });
  assert.equal(secret.value, MARKER, "blanked at once");
  await vi.waitFor(() => {
    assert.equal(secret.value, "");
  });
  assert.ok(nowhereInTheDom(MARKER));
});

test("a save after the page blanked an unsent secret asks for it again and sends nothing", async () => {
  const { container, field, saved, submit } = render(needing);
  const secret = field("Client secret");
  act(() => {
    type(field("Client ID"), "zd-app");
    type(secret, MARKER);
  });
  hideTab();

  await submit();

  assert.deepEqual(saved, []);
  assert.equal(
    container.querySelector("[role=alert]")?.textContent,
    "The secret was cleared for safety. Paste it again."
  );
  // Pasted again, it saves.
  act(() => {
    type(secret, MARKER);
  });
  await submit();
  assert.deepEqual(saved, [
    { clientId: "zd-app", name: "Zendesk", secret: MARKER },
  ]);
});

test("a save refused on the page blanks the secret, and the next save asks for it again", async () => {
  const { container, field, saved, submit } = render(needing);
  act(() => {
    type(field("Client secret"), MARKER);
  });
  await submit();
  act(() => {
    type(field("Client ID"), "zd-app");
  });
  await submit();
  assert.deepEqual(saved, []);
  assert.equal(
    container.querySelector("[role=alert]")?.textContent,
    "The secret was cleared for safety. Paste it again."
  );
});

test("an app saved without a secret, the field never typed in, is sent as it is", async () => {
  const { field, saved, submit } = render(needing);
  act(() => {
    type(field("Client ID"), "zd-app");
  });
  hideTab();
  await submit();
  assert.deepEqual(saved, [{ clientId: "zd-app", name: "Zendesk" }]);
});

test("a site app add sends the entered site and leaves the first client default to the service", async () => {
  const siteSuite: SuiteRow = {
    ...needing,
    needsApp: {
      redirect: "https://engine.example.com/connect/callback",
      site: "Your Zendesk subdomain",
    },
  };
  const { field, saved, submit } = render(siteSuite);
  act(() => {
    type(field("Client ID"), "zd-app");
    type(field("Your Zendesk subdomain"), "acme");
  });

  await submit();
  assert.deepEqual(saved, [
    { clientId: "zd-app", name: "Zendesk", site: "acme" },
  ]);
});

/** The sites a self-hosted service's form sends for what is typed: none when it refuses. */
const sentFor = async (site: string) => {
  const { field, saved, submit } = render({
    ...needing,
    needsApp: {
      redirect: "https://engine.example.com/connect/callback",
      site: "Your GitLab address",
      siteExample: "gitlab.com",
      siteKind: "host",
    },
  });
  act(() => {
    type(field("Client ID"), "gl-app");
    type(field("Your GitLab address"), site);
  });
  await submit();
  return saved.map((app) => app.site);
};

test("a site connect may take is sent, with a tailnet device's port, and none other", async () => {
  assert.deepEqual(await sentFor("GitLab.com"), ["GitLab.com"]);
  // check-public: allow-next-line a made-up tailnet, nobody's machine
  const device = "git.example-net.ts.net:8443";
  assert.deepEqual(await sentFor(device), [device]);
  assert.deepEqual(await sentFor("https://gitlab.com"), []);
  assert.deepEqual(await sentFor("gitlab"), []);
});

test("editing a bound client keeps its ID, shows redirects and never reads back its secret", async () => {
  const { container, field, saved, submit } = render(
    zendesk,
    undefined,
    existingClient
  );
  const clientId = field("Client ID");
  assert.equal(clientId.value, "zd-work-client");
  assert.equal(clientId.disabled, true);
  assert.equal(field("Client name").value, "Work");
  assert.equal(field("Replace client secret").value, "");
  assert.match(
    container.textContent ?? "",
    /No secret saved\. You can add one here\./u
  );
  assert.doesNotMatch(container.textContent, /keep the saved secret/u);
  assert.doesNotMatch(container.textContent ?? "", /old\.example/u);
  assert.equal(
    container.querySelector("code")?.textContent,
    existingClient.redirects.redirect
  );
  assert.match(container.textContent ?? "", /Open the app settings\./u);

  act(() => {
    type(field("Client name"), "Company");
  });
  await submit();

  assert.deepEqual(saved, [
    {
      clientId: "zd-work-client",
      clientRef: "app123",
      name: "Company",
    },
  ]);
  assert.equal(field("Replace client secret").value, "");
});

test("editing a client can make it the default without changing its secret", async () => {
  const { container, saved, submit } = render(zendesk, undefined, {
    ...existingClient,
    secretSet: true,
  });
  assert.match(container.textContent, /Leave blank to keep the saved secret/u);
  const checkbox = [...container.querySelectorAll("label")].find((each) =>
    each.textContent?.includes("Make default for new sign-ins")
  );
  assert.ok(checkbox, "a non-default client can become the default");
  const input = checkbox.querySelector("input");
  assert.ok(input instanceof HTMLInputElement);
  act(() => {
    input.click();
  });
  await submit();
  assert.deepEqual(saved, [
    {
      clientId: "zd-work-client",
      clientRef: "app123",
      makeDefault: true,
      name: "Work",
    },
  ]);
});
