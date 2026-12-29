// @vitest-environment happy-dom
// The one row and dialog, drawn and pressed as a person does: every service has the same button and
// menu, and what is given reaches connect through the page's own calls.
import assert from "node:assert/strict";

import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { sample } from "../../ui/fixtures/sample.ts";
import { APP_LACKS_RIGHTS, attemptWords } from "../../ui/src/failure-words.ts";
import { accountTitle } from "../../ui/src/look.ts";
import type { AccountRow, SuiteRow } from "../../ui/src/suites.ts";
import {
  buttonIn,
  choose,
  dialog,
  dialogIsOpen,
  findOwn,
  fix,
  isOff,
  lineOf,
  menuOf,
  send,
} from "./flow-dom.ts";
import { drawFlow as draw, PAGE, settled, suite } from "./flow-row.ts";

/** What the only account goes by. */
const ADA = "ada@example.com";

const press = (within: ParentNode, name: string) => {
  const button = [...within.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === name ||
      each.textContent.trim() === name
  );
  assert.ok(button, `there is a button ${name}`);
  act(() => {
    button.click();
  });
};
const submit = () => {
  const form = dialog().querySelector("form");
  assert.ok(form);
  act(() => {
    form.requestSubmit();
  });
};

test.for(["google", "todoist", "zendesk", "notes"])(
  "%s has the one button, and no other first step",
  (id) => {
    const row = suite(id);
    const { container } = draw(row);
    // Besides the covers, the one thing to press on an account that does not work, and its menu.
    const words = [
      ...container.querySelectorAll("button:not([data-private])"),
    ].flatMap(({ textContent }) =>
      ["", "Check now", "Sign in again"].includes(textContent.trim())
        ? []
        : [textContent.trim()]
    );
    assert.deepEqual(words, ["Add account"]);
  }
);

test("adding a second account asks for the app and starts beside the first", () => {
  const google = suite("google");
  const { container, starts, render } = draw(google);
  press(container, "Add account for Google");
  assert.match(dialog().textContent, /OAuth app/u);
  submit();
  assert.equal(starts.length, 1);
  assert.equal(
    google.accounts.some(({ account }) => account === starts[0]?.input.account),
    false
  );
  render({ wait: { name: "Google", suite: "google" } });
  assert.match(dialog().textContent, /Sign in at Google in the tab/u);
  render({ problem: "Google said no." });
  assert.match(dialog().textContent, /Google said no\./u);
});

/** What the dialog links to: the words, and the page. */
const linksOf = (shown: HTMLElement) =>
  [...shown.querySelectorAll("a")].map(({ href, textContent }) => [
    textContent,
    href,
  ]);

/** What the dialog says and links to once a sign-in for a new account ended so. */
const endedWith = (row: SuiteRow, problem: string) => {
  const { container, render, starts } = draw(row);
  press(container, `Add account for ${row.name}`);
  submit();
  assert.equal(starts.length, 1);
  render({ problem });
  assert.ok(dialog().textContent.includes(problem));
  return dialog();
};
const APP_HINT = /said something about permissions \("scopes"\) or the app/u;

const APPS = "https://example.com/apps";
const APP_PAGE = {
  from: { redirectIn: "Authorization, then Callback URL", url: APPS },
  redirect: "https://example.com/callback",
};
/** A service whose description says where its app is registered. */
const withAppPage = (id: string): SuiteRow => ({
  ...suite(id),
  newApp: APP_PAGE,
});

/** Until the page says what to do about a sign-in nobody came back from. */
const waitLong = async (show: () => void) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  show();
  assert.doesNotMatch(document.body.textContent, /Still waiting/u);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31_000);
  });
  assert.match(document.body.textContent, /Still waiting/u);
};

test("a sign-in through the person's own app nobody comes back from says to look at the app, with its page", async () => {
  const google = withAppPage("google");
  const wait = { name: "Google", suite: "google" };
  const { container, render } = draw(google);
  press(container, "Add account for Google");
  submit();
  await waitLong(() => {
    render({ wait });
  });
  assert.match(dialog().textContent, APP_HINT);
  assert.deepEqual(linksOf(dialog()), [["Where to get the app", APPS]]);
  // A service that lacks the address says so on its own page and sends nobody back.
  assert.match(
    dialog().textContent,
    /the app lacks this one\. In the app at Google: Authorization, then Callback URL\.https:\/\/example\.com\/callback/u
  );
});

test("the row says it too once the page was drawn anew", async () => {
  const { container, render } = draw(withAppPage("google"));
  await waitLong(() => {
    render({ wait: { name: "Google", suite: "google" } });
  });
  assert.match(container.textContent, APP_HINT);
  assert.deepEqual(linksOf(container), [["Where to get the app", APPS]]);
});

test("one through the app a service registers by itself says nothing of an app while it waits", async () => {
  const { container, render } = draw(withAppPage("todoist"));
  press(container, "Add account for Todoist");
  submit();
  await waitLong(() => {
    render({ wait: { name: "Todoist", suite: "todoist" } });
  });
  assert.doesNotMatch(document.body.textContent, APP_HINT);
});

test("the row says nothing of an app where the service makes one by itself", async () => {
  const { container, render } = draw(withAppPage("todoist"));
  await waitLong(() => {
    render({ wait: { name: "Todoist", suite: "todoist" } });
  });
  assert.doesNotMatch(container.textContent, APP_HINT);
});

test("a sign-in refused for a right leads to the app, and its sentence is not said twice", () => {
  const google = withAppPage("google");
  for (const account of [undefined, "Account 2"]) {
    const shown = endedWith(
      google,
      attemptWords(APP_LACKS_RIGHTS, "Google", account)
    );
    assert.deepEqual(linksOf(shown), [["Where to get the app", APPS]]);
    assert.doesNotMatch(shown.textContent, APP_HINT);
    press(shown, "Cancel");
  }
});

test("a sign-in the service did not complete says that the app has to be public, only where apps have no secret", () => {
  const problem = attemptWords("sign-in.not-completed", "Google");
  const hint = /has to be a public one at Google\./u;
  const google = suite("google");
  const from = { ...APP_PAGE.from, noSecret: true } as const;
  const shown = endedWith(
    { ...google, newApp: { ...APP_PAGE, from } },
    problem
  );
  assert.match(shown.textContent, hint);
  assert.deepEqual(linksOf(shown), [["Where to get the app", APPS]]);
  press(shown, "Cancel");
  assert.doesNotMatch(
    endedWith(withAppPage("google"), problem).textContent,
    hint
  );
});

test("an app the page can't name is hinted at only where the service makes none by itself, and led to once refused", async () => {
  const todoist = withAppPage("todoist");
  const [ada] = todoist.accounts;
  assert.ok(ada);
  const clients = ["one", "two"].map((ref) => ({
    accounts: [ada.account],
    clientId: `${ref}-id`,
    isDefault: ref === "one",
    name: ref,
    redirects: APP_PAGE,
    ref,
    secretSet: true,
    usable: true,
  }));
  const { container, render, starts } = draw({ ...todoist, clients });
  await choose(container, ada.who, "Sign in again");
  assert.match(dialog().textContent, /The app it has now/u);
  submit();
  assert.equal(starts.length, 1);
  render({ problem: attemptWords("sign-in.expired", "Todoist") });
  assert.match(dialog().textContent, /expired before it was finished/u);
  assert.doesNotMatch(dialog().textContent, APP_HINT);
  assert.deepEqual(linksOf(dialog()), []);
  // connect says this only of an app somebody registered.
  render({ problem: attemptWords(APP_LACKS_RIGHTS, "Todoist") });
  assert.deepEqual(linksOf(dialog()), [["Where to get the app", APPS]]);
});

test("a sign-in through the person's own app that ran out says to look at the app first, with its page", () => {
  const google = withAppPage("google");
  for (const account of [undefined, "Account 2"]) {
    const shown = endedWith(
      google,
      attemptWords("sign-in.expired", "Google", account)
    );
    assert.match(shown.textContent, APP_HINT);
    assert.deepEqual(linksOf(shown), [["Where to get the app", APPS]]);
    press(shown, "Cancel");
  }
  // Refused, it says so itself.
  const refused = attemptWords("sign-in.not-completed", "Google");
  assert.doesNotMatch(endedWith(google, refused).textContent, APP_HINT);
});

test("one that ran out says the address once, where the form says already what an app without an account must allow", () => {
  const google = withAppPage("google");
  const clients = (google.clients ?? []).map(
    ({ knowsAddress: _known, ...app }) => ({
      ...app,
      accounts: [],
      redirects: APP_PAGE,
    })
  );
  assert.ok(clients.length > 0);
  const shown = endedWith(
    { ...google, clients },
    attemptWords("sign-in.expired", "Google")
  );
  assert.match(shown.textContent, APP_HINT);
  assert.match(shown.textContent, /the app lacks the one above\./u);
  assert.equal(shown.textContent.split(APP_PAGE.redirect).length, 2);
  assert.equal(shown.textContent.split("In the app at Google:").length, 2);
});

test("one that ran out through the app a service registers by itself says nothing of an app", () => {
  const shown = endedWith(
    suite("todoist"),
    attemptWords("sign-in.expired", "Todoist")
  );
  assert.doesNotMatch(shown.textContent, APP_HINT);
});

test("a service with no app yet opens on the app's form with the address to allow", () => {
  const zendesk = suite("zendesk");
  const { container } = draw(zendesk);
  press(container, "Add account for Zendesk");
  assert.ok(zendesk.needsApp);
  assert.ok(dialog().textContent.includes(zendesk.needsApp.redirect));
  assert.match(dialog().textContent, /Client ID.*Client Secret/u);
});

test("a key is handed on once and stays nowhere in the page", () => {
  const { container, keys } = draw(suite("notes"));
  press(container, "Add account for Notes");
  const field = dialog().querySelector<HTMLInputElement>("[type=password]");
  assert.ok(field);
  field.value = " pasted-key ";
  submit();
  assert.equal(keys.length, 1);
  assert.equal(keys[0]?.key, "pasted-key");
  assert.equal(field.value, "");
  assert.equal(document.body.innerHTML.includes("pasted-key"), false);
});

test("a key given once is said to be saved, never connected, and nothing waits for an account", () => {
  const { accounts: _accounts, ...notes } = suite("notes");
  const declared = {
    keptElsewhere: false,
    kind: "one_time",
    owner: "running",
    readers: "none",
  } as const;
  const { container, render } = draw({ ...notes, accounts: [], declared });
  press(container, "Add account for Notes");
  const field = dialog().querySelector<HTMLInputElement>("[type=password]");
  assert.ok(field);
  field.value = "pasted-key";
  submit();
  assert.match(dialog().textContent, /Key saved/u);
  assert.doesNotMatch(document.body.textContent, /Connected|Checking/u);
  render({
    suite: {
      ...notes,
      accounts: [],
      declared: { ...declared, givenAt: "2026-02-20T09:00:00Z" },
    },
  });
  assert.match(container.textContent, /Given to Notes on 20 February/u);
});

/** A service whose key somebody else keeps on the server, where a paste here would go. */
const kept = (): SuiteRow => ({
  ...suite("notes"),
  accounts: [],
  declared: {
    keptElsewhere: true,
    kind: "key",
    owner: "running",
    readers: "owner",
  },
});
const paste = (value: string) => {
  const field = dialog().querySelector<HTMLInputElement>("[type=password]");
  assert.ok(field);
  field.value = value;
};

/** A new key's account, which connect took, and what still keeps it from being used. */
const takenRow = (more: Partial<AccountRow>) => {
  const row: SuiteRow = {
    ...suite("notes"),
    accounts: [],
    declared: {
      keptElsewhere: false,
      kind: "key",
      owner: "running",
      readers: "owner",
    },
  };
  const { container, render } = draw(row);
  press(container, "Add account for Notes");
  paste("pasted-key");
  submit();
  const [ada] = suite("todoist").accounts;
  assert.ok(ada);
  const added: SuiteRow = {
    ...row,
    accounts: [{ ...ada, account: "new", needsPerson: false, ...more }],
  };
  render({ suite: added });
  return { added, render };
};
const taken = (more: Partial<AccountRow>) => {
  takenRow(more);
  return dialog();
};

test("a key that was taken is said to be saved though its account still waits for the Allow", () => {
  const url = "https://engine.example.com/connect/allow";
  const shown = taken({ review: { url } });
  assert.match(shown.textContent, /Key saved/u);
  assert.match(shown.textContent, /until you allow it/u);
  assert.doesNotMatch(shown.textContent, /didn't work|Try again|Connected/u);
  assert.deepEqual(linksOf(shown), [["Allow", url]]);
});

test("a dialog that asks for the Allow stays while the lists are read again, and changes with their answer", () => {
  const url = "https://engine.example.com/connect/allow";
  const { added, render } = takenRow({ review: { url } });
  render({ page: { ...PAGE, reading: true }, suite: added });
  assert.match(dialog().textContent, /Key saved/u);
  assert.deepEqual(linksOf(dialog()), [["Allow", url]]);
  const [row] = added.accounts;
  assert.ok(row);
  const { review: _review, ...allowed } = row;
  render({
    suite: { ...added, accounts: [{ ...allowed, proof: "proved" }] },
  });
  assert.match(dialog().textContent, /Connected/u);
});

test("a key that was taken is said to be saved where only the server's setup keeps it back", () => {
  const shown = taken({ copyBlocked: "Notes" });
  assert.match(shown.textContent, /Key saved/u);
  assert.match(shown.textContent, /needs to remove it first/u);
  assert.doesNotMatch(shown.textContent, /didn't work|Try again/u);
});

test("a key that was taken is said to be saved though its APIs are switched off, with the page where that is known", () => {
  const url = "https://example.com/apis";
  const shown = taken({ apisOff: { names: ["Notes"], url }, proof: "proved" });
  assert.match(shown.textContent, /Key saved/u);
  assert.match(shown.textContent, /Notes can't work yet: its API is/u);
  assert.doesNotMatch(shown.textContent, /didn't work|Try again|Connected/u);
  assert.deepEqual(linksOf(shown), [["Switch on", url]]);
});

test("without that page the dialog says who can switch them on", () => {
  const shown = taken({ apisOff: { names: ["Notes"] }, proof: "proved" });
  assert.match(shown.textContent, /Key saved/u);
  assert.match(shown.textContent, /Whoever owns that project can switch it/u);
  assert.equal(shown.querySelector("a") === null, true);
});

test("a key its service refuses did not work, whatever else its account waits for", () => {
  const [ada] = suite("todoist").accounts;
  const service = sample.services.find(({ id }) => id === "todoist");
  const account = sample.accounts.find((each) => each.service === "todoist");
  assert.ok(ada && service && account);
  const shown = taken({
    proof: "refused",
    review: { url: "https://engine.example.com/connect/allow" },
    told: {
      account: { ...account, status: "connected", trouble: "key_refused" },
      service,
    },
  });
  assert.match(shown.textContent, /That didn't work/u);
  assert.match(shown.textContent, /refuse|accept/u);
  assert.doesNotMatch(shown.textContent, /Key saved|until you allow it/u);
});

test("while one key of a service is on its way, another cannot be sent and be lost", () => {
  const row = suite("notes");
  const { container, give, render } = draw({ ...row, accounts: [] });
  press(container, "Add account for Notes");
  assert.equal(buttonIn(dialog(), "Connect").disabled, false);
  render({ give: { ...give, pending: () => true } });
  assert.equal(buttonIn(dialog(), "Connect").disabled, true);
  render({ give });
  assert.equal(buttonIn(dialog(), "Connect").disabled, false);
  // Nor while a sign-in of the service is only being opened.
  render({ opening: true });
  assert.equal(buttonIn(dialog(), "Connect").disabled, true);
});

test("a key its service refuses still did not work", () => {
  const shown = taken({ proof: "refused" });
  assert.match(shown.textContent, /That didn't work/u);
  assert.match(shown.textContent, /Try again/u);
});

test("a key kept here by somebody else is replaced only by the button that says so", async () => {
  const { consents, container, keys } = draw(kept());
  press(container, "Add account for Notes");
  assert.match(
    dialog().textContent,
    /A key for this is already kept on this server\. This one takes its place\./u
  );
  assert.match(dialog().textContent, /Replace it/u);
  assert.deepEqual(consents, []);
  paste("pasted-key");
  await act(async () => {
    dialog().querySelector("form")?.requestSubmit();
    await settled();
  });
  assert.deepEqual(consents, [[undefined, "notes"]]);
  assert.deepEqual(keys, [{ key: "pasted-key", replace: "consent-1" }]);
});

test("Cancel while a consent is on its way sends nothing, whatever connect answers then", async () => {
  const { promise, resolve } = Promise.withResolvers<string | undefined>();
  const { consents, container, keys } = draw(
    kept(),
    undefined,
    async () => await promise
  );
  press(container, "Add account for Notes");
  paste("pasted-key");
  await act(async () => {
    dialog().querySelector("form")?.requestSubmit();
    await settled();
  });
  assert.equal(consents.length, 1);
  assert.doesNotMatch(dialog().textContent, /Key saved|didn't work/u);
  press(dialog(), "Cancel");
  await act(async () => {
    resolve("consent-1");
    await settled();
  });
  assert.deepEqual(keys, []);
});

test("a sign-in that replaces a key starts in the click, and asks for its consent itself", async () => {
  const google = suite("google");
  const [ada] = google.accounts;
  assert.ok(ada);
  const { consents, container, starts } = draw({
    ...google,
    accounts: [{ ...ada, keptAt: google.services.map(({ id }) => id) }],
    declared: {
      keptElsewhere: true,
      kind: "key",
      owner: "running",
      readers: "owner",
    },
  });
  await choose(container, ADA, "Sign in again");
  submit();
  const [start] = starts;
  assert.ok(start?.consent);
  assert.deepEqual(consents, []);
  assert.equal(await start.consent(), "consent-1");
  assert.equal(consents.length, 1);
});

test("Cancel on the row gives up a consent asked for beside the page", async () => {
  const google = suite("google");
  const { consents, container, render, starts } = draw(
    {
      ...google,
      accounts: [],
      declared: {
        keptElsewhere: true,
        kind: "key",
        owner: "running",
        readers: "owner",
      },
    },
    undefined,
    async () => await Promise.withResolvers<string | undefined>().promise
  );
  press(container, "Add account for Google");
  submit();
  const [start] = starts;
  assert.ok(start?.consent);
  const asked = start.consent();
  assert.equal(consents.length, 1);
  render({
    page: { ...PAGE, clickedHere: start },
    wait: { name: "Google", suite: "google" },
  });
  press(container, "Cancel");
  assert.equal(await asked, undefined);
});

test("a key typed for an account that is gone meanwhile goes to no other, and the dialog says so", async () => {
  const notes = suite("notes");
  const [ada] = suite("todoist").accounts;
  assert.ok(ada);
  const { container, keys, render } = draw({ ...notes, accounts: [ada] });
  await choose(container, ada.who, "Sign in again");
  paste("pasted-key");
  render({ suite: { ...notes, accounts: [] } });
  assert.match(dialog().textContent, /This account isn't here any more/u);
  assert.equal(dialog().querySelector("[type=password]") === null, true);
  assert.deepEqual(keys, []);
});

test("an account with nothing to sign in again is never signed in with a service the person left out", async () => {
  const google = suite("google");
  const [ada] = google.accounts;
  assert.ok(ada);
  const { container, starts } = draw({
    ...google,
    accounts: [{ ...ada, again: undefined, needsPerson: true }],
  });
  const entries = await menuOf(container, ADA);
  const again = entries.find(({ name }) => name === "Sign in again");
  assert.deepEqual(
    [again?.off, again?.why],
    [true, "Nothing this account is used for can be signed in right now."]
  );
  assert.deepEqual(starts, []);
});

test("a sign-in pressed while another of the service is being opened leaves that one its dialog", async () => {
  const todoist = suite("todoist");
  const [ada] = todoist.accounts;
  assert.ok(ada);
  // Kept apart from another service's sign-in, it asks for nothing, so no form is there to be off.
  const { container, render, starts } = draw({
    ...todoist,
    accounts: [
      { ...ada, needsPerson: true },
      {
        ...ada,
        account: "bob",
        email: "bob@example.com",
        needsPerson: true,
        who: "bob@example.com",
      },
    ],
    apart: true,
    clients: [],
  });
  render({ opening: true });
  await fix(container, ada.who, "Sign in again");
  assert.deepEqual(starts, []);
  assert.equal(dialogIsOpen(), false);
  render({ opening: false });
  await fix(container, ada.who, "Sign in again");
  assert.equal(starts.length, 1);
});

test("nothing is said of replacing where nothing is kept", () => {
  const { consents, container, keys } = draw(suite("notes"));
  press(container, "Add account for Notes");
  assert.doesNotMatch(dialog().textContent, /takes its place|Replace/u);
  paste("pasted-key");
  submit();
  assert.equal(keys.length, 1);
  assert.deepEqual(consents, []);
});

test("a key saved here before is connected with the field left empty", () => {
  const notes = suite("notes");
  const { container, keys } = draw({
    ...notes,
    accounts: [],
    keyHere: { ...notes.keyHere, saved: true, service: "notes" },
  });
  press(container, "Add account for Notes");
  submit();
  assert.deepEqual(keys, [{}]);
});

test("a sign-in iii's browser refused goes to a tab of the person's own next", () => {
  const { container, render, ways } = draw(suite("google"));
  press(container, "Add account for Google");
  submit();
  render({
    page: { ...PAGE, fallen: true },
    problem: "It ran out.",
  });
  submit();
  assert.deepEqual(ways, ["here", "tab"]);
});

test("a key kept in the place of one account's is replaced for that account alone", async () => {
  const [ada] = suite("todoist").accounts;
  assert.ok(ada);
  const { consents, container, keys } = draw({
    ...kept(),
    accounts: [{ ...ada, keptAt: ["notes"], keptElsewhere: true }],
  });
  await fix(container, ada.who, "Sign in again");
  paste("pasted-key");
  await send("Replace it");
  assert.deepEqual(consents, [[ada.account, "notes"]]);
  assert.deepEqual(keys, [
    { account: ada.account, key: "pasted-key", replace: "consent-1" },
  ]);
});

test("nothing is offered for a row connect cannot keep current, and it says why", async () => {
  const [ada] = suite("todoist").accounts;
  assert.ok(ada);
  const { container } = draw({
    ...kept(),
    accounts: [{ ...ada, needsPerson: true }],
    declared: {
      held: true,
      keptElsewhere: false,
      kind: "key",
      owner: "running",
      readers: "owner",
    },
  });
  assert.equal(buttonIn(container, "Add account for Notes").disabled, true);
  assert.match(container.textContent, /nothing to do for it on this page/u);
  assert.equal(findOwn(container, "Sign in again:", ada.who), undefined);
  assert.equal(await isOff(container, ada.who, "Sign in again"), true);
});

test("an account whose app is gone gets the app's form, then its own sign-in", async () => {
  const google = suite("google");
  const [ada] = google.accounts;
  assert.ok(ada && google.givenApp);
  const {
    clients: _clients,
    givenApp: needsApp,
    newApp: _new,
    ...bare
  } = google;
  const { container } = draw({
    ...bare,
    accounts: [{ ...ada, again: undefined, needsPerson: true, turnOn: [] }],
    needsApp,
  });
  await fix(container, ADA, "Sign in again");
  assert.match(dialog().textContent, /Client ID.*Client Secret/u);
  buttonIn(dialog(), "Save and continue");
});

test("a renamed account says who it is, and only one of several says it is the default", () => {
  const google = suite("google");
  const [first, second] = google.accounts;
  assert.ok(first && second);
  const { container, render } = draw({
    ...google,
    accounts: [{ ...first, named: true }, second],
  });
  const line = lineOf(container, first.account);
  assert.ok(line.textContent.includes(first.who), "the email stands beside it");
  assert.match(line.textContent, /Default/u);
  assert.doesNotMatch(
    lineOf(container, accountTitle(second).title).textContent,
    /Default/u
  );
  render({ suite: { ...google, accounts: [first] } });
  assert.doesNotMatch(lineOf(container, ADA).textContent, /Default/u);
});
