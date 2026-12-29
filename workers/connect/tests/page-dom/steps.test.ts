// @vitest-environment happy-dom
// The row of a service whose own worker signs it in (one-flow/step-flow.tsx), as the person sees it:
// the one button, dialog and menu every service has, accounts by who they are in one of the four
// states, a QR code or a code only while it works, fields nothing in React holds, a tab that opens in
// the Browser panel, and none of the words for how the sign-in is built.
import assert from "node:assert/strict";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test, vi } from "vitest";

import type { StepShown } from "../../src/contracts.ts";
import { OwnStep } from "../../ui/src/one-flow/own-step.tsx";
import { PAGE } from "../../ui/src/steps-state.ts";
import { stepsUnder } from "../../ui/src/steps.ts";
import type { StepAccountRow, StepRow } from "../../ui/src/steps.ts";
import { chat, several as severalNumbers } from "../service-answers.ts";
import {
  accountsIn,
  buttonIn,
  dialog,
  dialogIsOpen,
  findButton,
  has,
  isOff,
  lineOf,
  menuOf,
  pressIn,
  rename,
} from "./flow-dom.ts";
import { broadcast } from "./named-world.ts";
import { drawStep, NOW } from "./step-page.ts";

const ROW: StepRow = {
  accounts: [],
  accounts_kept: "several",
  id: "chat-bridge-chat",
  name: "Chat",
  reach: "running",
  worker: "chat-bridge",
};
const PHONE = "+41 79 000 00 01";
const OTHER = "+41 79 000 00 02";
/** What the only account goes by. */
const ACCOUNT = PHONE;
const main: StepAccountRow = {
  account: "main",
  name: PHONE,
  status: "connected",
};
const withAccounts = (...accounts: StepAccountRow[]): StepRow => ({
  ...ROW,
  accounts,
});

const SOON = new Date(Date.now() + 60_000).toISOString();
const PAST = new Date(Date.now() - 1000).toISOString();

/** Words for how a sign-in is built, or who builds it: none may reach the person. */
const INTERNAL = /bridge|matrix|\bworker\b|\bsteps?\b|sign_in|chat-bridge/iu;

interface Asked {
  readonly account?: string;
  readonly input?: Readonly<Record<string, string>>;
  readonly replace?: boolean;
  readonly sign_in_id?: string;
}
const step = (payload: Asked) => [
  "connect::steps::step",
  { page: PAGE, service: ROW.id, ...payload },
];
const forget = (account: string) => [
  "connect::steps::forget",
  { account, service: ROW.id },
];
const cancelled = [
  "connect::steps::cancel",
  { page: PAGE, service: ROW.id, sign_in_id: "si-1" },
];

test("no account: the one button starts at once, and names nothing internal", async () => {
  const page = await drawStep(ROW);
  assert.doesNotMatch(page.text(), INTERNAL);
  await page.add();
  assert.equal(has(dialog(), "form"), false);
  assert.match(dialog().textContent, /Add Chat account.*Asking Chat…/u);
  assert.deepEqual(page.asked(), [step({})]);
});

test("another account is a new one, naming none", async () => {
  const page = await drawStep(withAccounts(main));
  await page.add();
  assert.deepEqual(page.asked(), [step({})]);
});

test("a named account is titled by its name with who it is under it; Rename sends the name the person typed", async () => {
  const page = await drawStep(
    withAccounts({ ...main, account: "work", title: "work" })
  );
  assert.deepEqual(accountsIn(page.container), ["work"]);
  assert.match(
    lineOf(page.container, "work").textContent,
    /\+41 79 000 00 01/u
  );
  await rename(page.container, "work", "work");
  assert.match(dialog().textContent, /It has that name already\./u);
  await pressIn(dialog(), "Cancel");
  await rename(page.container, "work", "  Work phone  ");
  // Rename changes only the name shown; the account it names stays work.
  assert.deepEqual(page.asked(), [
    [
      "connect::steps::rename",
      { account: "work", service: ROW.id, title: "Work phone" },
    ],
  ]);
});

test("the way back to its phone number is there while the person's name is, and sends no name", async () => {
  const back = "Use the phone number again";
  const unnamed = await drawStep(withAccounts(main));
  await unnamed.choose(PHONE, "Rename");
  assert.equal(findButton(dialog(), back), undefined);
  await pressIn(dialog(), "Cancel");
  const page = await drawStep(withAccounts({ ...main, title: "Work" }));
  await page.choose("Work", "Rename");
  await pressIn(dialog(), back);
  assert.equal(dialogIsOpen(), false);
  assert.deepEqual(page.asked(), [
    ["connect::steps::rename", { account: "main", service: ROW.id }],
  ]);
});

test("on a shared screen its number is covered under its name", async () => {
  await broadcast();
  const page = await drawStep(
    withAccounts({ ...main, account: "work", title: "work" })
  );
  buttonIn(
    lineOf(page.container, "work"),
    "phone number of work hidden in broadcast mode"
  );
  assert.doesNotMatch(document.documentElement.outerHTML, /\+41/u);
});

test("an account not yet named never goes by connect's name for it", async () => {
  const page = await drawStep(
    withAccounts({ ...main, account: "account-2", name: OTHER })
  );
  assert.deepEqual(accountsIn(page.container), [OTHER]);
  assert.equal(page.text().includes("account-2"), false);
});

const QR: StepShown = {
  account: "main",
  data: "QR-PLANTED-dom",
  expires_at: SOON,
  instead: { input: { use: "code" }, label: "Use a code instead" },
  show: "qr",
  sign_in_id: "si-1",
};

test("the dialog shows the QR code while it works, what to do, how long it lasts, another way, and Cancel", async () => {
  const page = await drawStep(ROW, { steps: [QR, QR] });
  await page.add();
  const text = dialog().textContent;
  assert.match(text, /Scan this QR code with Chat on your phone\./u);
  assert.match(text, /Works for \d+ more seconds\./u);
  assert.equal(has(dialog(), "figure canvas"), true);
  assert.equal(
    dialog().querySelector("figcaption")?.textContent,
    "QR code to sign in to Chat"
  );
  // Drawn, never written: the code is not in the page's text or attributes.
  assert.equal(document.body.innerHTML.includes("QR-PLANTED-dom"), false);
  // A recorded session leaves out what a step shows.
  assert.equal(has(dialog(), ".ph-no-capture canvas"), true);
  assert.doesNotMatch(text, INTERNAL);
  assert.equal(page.adds(), false);
  await page.pressDialog("Use a code instead");
  await page.pressDialog("Cancel");
  assert.equal(dialogIsOpen(), false);
  assert.deepEqual(page.asked(), [
    step({}),
    step({ input: { use: "code" }, sign_in_id: "si-1" }),
    cancelled,
  ]);
});

test("what its worker says of the row stands on it without any account, read again as a sign-in is cancelled", async () => {
  const note = "A recent Chat sign-in did not finish.";
  const page = await drawStep(ROW, { steps: [QR] });
  assert.equal(page.text().includes(note), false);
  await page.add();
  page.listNext({ ...ROW, note });
  await page.pressDialog("Cancel");
  assert.equal(page.text().includes(note), true);
  assert.equal(page.adds(), true);
});

test.each<[string, StepShown]>([
  ["ends", { ended: { why: "This sign-in ended." } }],
  ["is refused", { refused: { why: "Chat refused it." } }],
])(
  "what its worker says of the row is read as a sign-in %s by itself, and why it stopped stays",
  async (_how, stopped) => {
    const note = "A recent Chat sign-in did not finish.";
    const page = await drawStep(ROW, { steps: [stopped] });
    page.listNext({ ...ROW, note });
    await page.add();
    assert.equal(page.lists(), 2);
    assert.equal(page.text().includes(note), true);
    assert.match(dialog().textContent, /This sign-in ended|Chat refused it/u);
  }
);

test("a QR code that cannot be drawn is said in words, and its other way stays", () => {
  // Connect sends none that large, so this one is given to the step itself.
  const container = document.createElement("div");
  const root = createRoot(container);
  const asked: unknown[] = [];
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  act(() => {
    root.render(
      createElement(OwnStep, {
        name: "Chat",
        onAnswer: () => assert.fail("nothing is asked"),
        onInstead: (input) => {
          asked.push(input);
        },
        onOpenTab: () => assert.fail("no tab is named"),
        phase: {
          account: "main",
          data: "€".repeat(2048),
          expiresAt: SOON,
          instead: { input: { use: "code" }, label: "Use a code instead" },
          kind: "qr",
          signInId: "si-1",
        },
      })
    );
  });
  assert.match(container.textContent, /This QR code can't be shown here\./u);
  assert.equal(container.innerHTML.includes("€€€"), false);
  act(() => {
    buttonIn(container, "Use a code instead").click();
  });
  assert.deepEqual(asked, [{ use: "code" }]);
});

test("a code is shown to enter, and once it ran out a new one is said to come", async () => {
  const code: StepShown = {
    account: "main",
    code: "AB12-CD34",
    expires_at: SOON,
    show: "code",
    sign_in_id: "si-1",
  };
  const live = await drawStep(ROW, { steps: [code] });
  await live.add();
  assert.match(
    dialog().textContent,
    /Enter this code in Chat on your phone\..*AB12-CD34/u
  );
  await live.pressDialog("Cancel");
  const over = await drawStep(ROW, { steps: [{ ...code, expires_at: PAST }] });
  await over.add();
  const text = dialog().textContent;
  assert.equal(text.includes("AB12-CD34"), false);
  assert.match(text, /This one ran out\. Waiting for a new one/u);
});

/** A field the open dialog asks for. */
const field = (name: string) => {
  const found = dialog().querySelector<HTMLInputElement>(
    `input[name="${name}"]`
  );
  assert.ok(found, name);
  return found;
};

test("fields asked are read once on Continue and blanked; an empty one is asked for again", async () => {
  const page = await drawStep(ROW, {
    steps: [
      {
        account: "main",
        ask: [
          { kind: "phone", label: "Phone number", name: "phone" },
          { kind: "password", label: "Two-step password", name: "password" },
        ],
        sign_in_id: "si-1",
      },
    ],
  });
  await page.add();
  assert.equal(field("phone").type, "tel");
  assert.equal(field("password").type, "password");
  assert.match(dialog().textContent, /Chat needs this to continue\./u);
  const submit = async () => {
    await act(async () => {
      field("phone").form?.requestSubmit();
      await Promise.resolve();
    });
  };
  field("phone").value = "+41795550199";
  await submit();
  assert.deepEqual(page.asked(), [step({})]);
  assert.match(dialog().textContent, /Fill in Two-step password/u);
  const [phone, password] = [field("phone"), field("password")];
  phone.value = "+41795550199";
  password.value = "pw-dom";
  await submit();
  assert.deepEqual(
    page.asked().at(-1),
    step({
      input: { password: "pw-dom", phone: "+41795550199" },
      sign_in_id: "si-1",
    })
  );
  assert.equal(password.value, "");
  assert.equal(phone.value, "");
  assert.equal(document.body.innerHTML.includes("pw-dom"), false);
});

test("a tab of iii's browser opens beside the page as the step names it, with no dialog over it, and again on demand", async () => {
  const page = await drawStep(ROW, {
    steps: [
      { account: "main", browser: { tab: "tab-sign-in" }, sign_in_id: "si-1" },
    ],
  });
  await page.add();
  assert.equal(dialogIsOpen(), false);
  assert.match(page.text(), /Sign in to Chat in the Browser panel/u);
  await pressIn(page.container, "Open the Browser panel");
  const panel = { context: { sessionId: "tab-sign-in" }, pageId: "browser" };
  assert.deepEqual(page.opened, [panel, panel]);
  assert.equal(page.adds(), false);
  await pressIn(page.container, "Cancel");
  assert.deepEqual(page.asked().at(-1), cancelled);
  assert.doesNotMatch(page.text(), /Browser panel/u);
});

test("the dialog moves on by itself, and ends on the account the list then has", async () => {
  const page = await drawStep(ROW, {
    steps: [{ account: "main", done: { name: PHONE } }],
  });
  page.listNext(withAccounts(main));
  await page.add();
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /Connected.*\+41 79 000 00 01/u);
  });
  await page.pressDialog("Done");
  assert.equal(dialogIsOpen(), false);
  assert.equal(page.asked().length, 1);
});

test("accounts by their numbers: connected, or needing sign-in with the reason, each with the same menu", async () => {
  const page = await drawStep(
    withAccounts(main, {
      account: "account-2",
      name: OTHER,
      reason: "Chat signed this account out. Sign in again.",
      reason_key: "steps.report.sign-in-again",
      status: "needs_sign_in",
    })
  );
  assert.match(lineOf(page.container, PHONE).textContent, /Connected/u);
  assert.match(
    lineOf(page.container, OTHER).textContent,
    /Needs sign-in.*Chat signed this account out\. Sign in again\./u
  );
  assert.equal(page.text().includes("account-2"), false);
  assert.doesNotMatch(page.text(), INTERNAL);
  const entries = await menuOf(page.container, PHONE);
  assert.deepEqual(
    entries.map(({ name, off }) => [name, off]),
    [
      ["Rename", false],
      // A live login is never replaced: it is removed, then signed in.
      ["Sign in again", true],
      ["What it may do", false],
      ["Limits", false],
      ["Remove", false],
    ]
  );
  assert.equal(
    entries[1]?.why,
    "It is signed in. To sign in as someone else, remove it first."
  );
  assert.equal(page.fixOf(PHONE, "Sign in again") === undefined, true);
  await page.fix(OTHER, "Sign in again");
  assert.match(dialog().textContent, /^\+41 79 000 00 02/u);
  assert.deepEqual(page.asked(), [step({ account: "account-2" })]);
});

for (const key of ["steps.report.unavailable", "steps.report.held"]) {
  test(`${key} is an Error with its sentence, and Check now asks its worker instead of signing in`, async () => {
    const reason = "Chat could not be reached on this machine when it checked.";
    const page = await drawStep(
      withAccounts({
        ...main,
        reason,
        reason_key: key,
        status: "needs_sign_in",
      })
    );
    const line = lineOf(page.container, ACCOUNT).textContent;
    assert.match(line, /Error/u);
    assert.doesNotMatch(line, /Needs sign-in/u);
    assert.equal(line.split(reason).length, 2);
    await page.fix(ACCOUNT, "Check now");
    assert.deepEqual(page.asked(), [
      ["connect::steps::check", { account: "main", service: ROW.id }],
    ]);
    assert.equal(dialogIsOpen(), false);
  });
}

test("one its worker could not reach stays connected; one its service holds back is an Error that opens no sign-in", async () => {
  const at = new Date(NOW - 5 * 60_000).toISOString();
  const away = await drawStep(
    withAccounts({
      ...main,
      checked_at: at,
      reason: "Chat could not be reached on this machine when it checked.",
      reason_key: "steps.report.unavailable",
    })
  );
  assert.match(
    lineOf(away.container, ACCOUNT).textContent,
    /Connected.*Couldn't check just now\. Last checked 5 minutes ago\./u
  );
  const held = withAccounts({
    ...main,
    checked_at: at,
    reason: "Chat is holding this account back.",
    reason_key: "steps.report.held",
  });
  const page = await drawStep(held);
  assert.match(
    lineOf(page.container, ACCOUNT).textContent,
    /Error.*holding this account back.*Check now$/u
  );
  assert.equal(page.fixOf(ACCOUNT, "Sign in again") === undefined, true);
  assert.deepEqual(stepsUnder([held], "attention"), [held]);
  assert.deepEqual(stepsUnder([held], "connected"), []);
});

/** One its network said it will unlink in two days, and its new code. */
const ending = withAccounts({
  ...main,
  checked_at: new Date(NOW).toISOString(),
  ends: {
    at: new Date(NOW + 2 * 86_400_000).toISOString(),
    latest: false,
    open_app: true,
    soon: true,
  },
});
const NEW_CODE: StepShown = {
  account: "main",
  data: "QR-NEW",
  expires_at: SOON,
  show: "qr",
  sign_in_id: "si-1",
};
const LEFTOVER = /You can remove the old entry under Linked devices/u;

test("one its network is about to unlink is signed in again at once, straight to the new code; stopping it changes nothing", async () => {
  const page = await drawStep(ending, { steps: [NEW_CODE] });
  const says = () => lineOf(page.container, ACCOUNT).textContent;
  assert.match(
    says(),
    /Connected.*Open Chat on your phone before .*, or it unlinks this server\./u
  );
  const entries = await menuOf(page.container, ACCOUNT);
  const again = entries.find(({ name }) => name === "Sign in again");
  assert.deepEqual([again?.off, again?.why], [false, undefined]);
  await page.fix(ACCOUNT, "Sign in again");
  assert.deepEqual(page.asked(), [step({ account: "main" })]);
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /[Ss]can/u);
  });
  // Its phone was opened meanwhile, which kept the link: there is no second entry to remove.
  page.listNext(withAccounts(main));
  await page.pressDialog("Cancel");
  assert.equal(dialogIsOpen(), false);
  assert.doesNotMatch(says(), LEFTOVER);
});

test("once it is linked again its row says that the old entry can go, until the next sign-in", async () => {
  const page = await drawStep(ending, {
    steps: [{ account: "main", done: { name: PHONE } }],
  });
  page.listNext(withAccounts(main));
  await page.fix(ACCOUNT, "Sign in again");
  await vi.waitFor(() => {
    buttonIn(dialog(), "Done");
  });
  await page.pressDialog("Done");
  assert.match(lineOf(page.container, ACCOUNT).textContent, LEFTOVER);
});

test("while a service's worker does not run, the menu says why nobody can sign in", async () => {
  const page = await drawStep({
    ...withAccounts({ ...main, status: "needs_sign_in" }),
    reach: "not_running",
  });
  const entries = await menuOf(page.container, ACCOUNT);
  const again = entries.find(({ name }) => name === "Sign in again");
  assert.deepEqual(
    [again?.off, again?.why],
    [true, "Chat can't be signed in right now: it isn't running here."]
  );
});

test("Check now on one its service holds back says when no answer came", async () => {
  const page = await drawStep(
    withAccounts({
      ...main,
      checked_at: new Date(NOW - 5 * 60_000).toISOString(),
      reason: "Chat is holding this account back.",
      reason_key: "steps.report.held",
    }),
    { checks: () => ({ checked: false }) }
  );
  await page.fix(ACCOUNT, "Check now");
  await vi.waitFor(() => {
    assert.match(
      lineOf(page.container, ACCOUNT).textContent,
      /Error.*Couldn't check just now.*holding this account back/u
    );
  });
});

test.each([
  "steps.report.sign-in-again",
  "steps.report.permission-missing",
  "steps.report.does-not-work",
  undefined,
])("the reason %s asks for a sign-in", async (key) => {
  const reasoned: StepAccountRow = {
    ...main,
    reason: "Sign in again.",
    status: "needs_sign_in",
  };
  const page = await drawStep(
    withAccounts(
      key === undefined ? reasoned : { ...reasoned, reason_key: key }
    )
  );
  assert.match(lineOf(page.container, ACCOUNT).textContent, /Needs sign-in/u);
  assert.equal(page.fixOf(ACCOUNT, "Sign in again")?.disabled, false);
});

/** The line of a connected account whose worker last reported so many minutes ago, if ever. */
const reported = async (minutes?: number) => {
  const account: StepAccountRow =
    minutes === undefined
      ? main
      : { ...main, checked_at: new Date(NOW - minutes * 60_000).toISOString() };
  const page = await drawStep(withAccounts(account));
  return lineOf(page.container, ACCOUNT).textContent;
};

test.each([
  [undefined, /^(?!.*(?:Checked|Couldn't)).*Connected/u],
  [5, /Connected.*Checked 5 minutes ago/u],
  [179, /Connected.*Checked 2 hours ago/u],
  [180, /Connected.*Checked 3 hours ago/u],
  // An old report says that nobody answered lately, never that the account stopped working.
  [181, /Connected.*Couldn't check just now\. Last checked 3 hours ago\./u],
  [
    3 * 24 * 60,
    /Connected.*Couldn't check just now\. Last checked 3 days ago\./u,
  ],
])("last reported %s minutes ago", async (minutes, says) => {
  assert.match(await reported(minutes), says);
});

test("a removal its worker did not answer keeps the account and says why, with Try again as its one way on", async () => {
  const why =
    "Chat did not answer the sign-out, so it may still be signed in on this machine. Try again.";
  const page = await drawStep(withAccounts(main), {
    forgets: { removed: false, why },
  });
  await page.choose(ACCOUNT, "Remove");
  await page.pressDialog("Remove");
  await vi.waitFor(() => {
    assert.match(
      lineOf(page.container, ACCOUNT).textContent,
      /Error.*may still be signed in on this machine/u
    );
  });
  // The person agreed already: it is asked once more, the same way.
  await page.fix(ACCOUNT, "Try again");
  assert.deepEqual(page.asked(), [forget("main"), forget("main")]);
});

test("another page has it: Start here instead takes it over, for the account asked for", async () => {
  const page = await drawStep(
    withAccounts({ ...main, status: "needs_sign_in" }),
    {
      steps: [
        { elsewhere: { why: "Chat is being signed in on another page." } },
      ],
    }
  );
  await page.fix(ACCOUNT, "Sign in again");
  assert.match(
    dialog().textContent,
    /Chat is being signed in on another page\./u
  );
  await page.pressDialog("Start here instead");
  assert.deepEqual(
    page.asked().at(-1),
    step({ account: "main", replace: true })
  );
});

test("not reached: Try again goes on with the same sign-in, and Cancel leaves it", async () => {
  const page = await drawStep(ROW, {
    steps: [
      QR,
      {
        unavailable: {
          why: "Chat did not answer, so nothing changed. Try again.",
        },
      },
    ],
  });
  await page.add();
  await page.pressDialog("Use a code instead");
  assert.match(dialog().textContent, /did not answer/u);
  await page.pressDialog("Try again");
  assert.deepEqual(page.asked().at(-1), step({ sign_in_id: "si-1" }));
  await page.pressDialog("Cancel");
  assert.deepEqual(page.asked().at(-1), cancelled);
});

test("why it stopped is said, and Try again starts anew", async () => {
  const page = await drawStep(ROW, {
    steps: [{ ended: { why: "This sign-in has ended. Start again." } }],
  });
  await page.add();
  assert.match(dialog().textContent, /This sign-in has ended/u);
  await page.pressDialog("Try again");
  assert.deepEqual(page.asked(), [step({}), step({})]);
});

test.each([
  ["not_running", /can't be signed in right now: it isn't running here/u],
  ["unknown", /Couldn't check whether Chat can be signed in right now\./u],
] as const)(
  "a service whose reach is %s says so and starts no sign-in",
  async (reach, says) => {
    const page = await drawStep({ ...ROW, reach });
    assert.match(page.text(), says);
    assert.equal(page.adds(), false);
  }
);

test.each([
  ["not_running", /Chat isn't running on this machine right now\./u],
  ["unknown", /Couldn't check Chat just now\./u],
] as const)(
  "a connected account whose worker's reach is %s is never called connected, nor gone",
  async (reach, says) => {
    const page = await drawStep({ ...withAccounts(main), reach });
    const line = lineOf(page.container, ACCOUNT).textContent;
    assert.match(line, says);
    assert.match(line, /Error/u);
    assert.doesNotMatch(page.text(), /Connected|Needs sign-in/u);
    assert.doesNotMatch(page.text(), INTERNAL);
    assert.equal(await isOff(page.container, ACCOUNT, "Sign in again"), true);
    // Naming it reaches nothing but the page, so it is offered while its worker is away.
    assert.equal(await isOff(page.container, ACCOUNT, "Rename"), false);
    assert.equal(await isOff(page.container, ACCOUNT, "Remove"), false);
  }
);

test("an account without a name to show goes by the network, never an id", async () => {
  const page = await drawStep(withAccounts({ ...main, name: "" }));
  assert.deepEqual(accountsIn(page.container), ["Chat"]);
  assert.equal(page.text().includes("main"), false);
  await page.choose("Chat", "Remove");
  await page.pressDialog("Remove");
  assert.deepEqual(page.asked(), [forget("main")]);
});

test("a network that keeps one account takes no other while one is there; one that keeps several does", async () => {
  const limit = "Chat takes one account on this machine for now.";
  const one = await drawStep({ ...withAccounts(main), accounts_kept: "one" });
  assert.equal(one.text().includes(limit), true);
  assert.equal(one.adds(), false);
  const several = await drawStep(withAccounts(main));
  assert.equal(several.text().includes(limit), false);
  assert.equal(several.adds(), true);
  // With none there yet, one is offered either way.
  const empty = await drawStep({ ...ROW, accounts_kept: "one" });
  assert.equal(empty.text().includes(limit), false);
  assert.equal(empty.adds(), true);
});

test("a row its worker says cannot start says why before anything is pressed", async () => {
  const why = "Chat's browser sign-in isn't available on this machine.";
  const empty = await drawStep({ ...ROW, unavailable: why });
  assert.equal(empty.text().includes(why), true);
  assert.equal(empty.adds(), false);
  const kept = await drawStep({
    ...withAccounts({ ...main, status: "needs_sign_in" }),
    unavailable: why,
  });
  assert.equal(kept.text().includes(why), true);
  assert.equal(kept.fixOf(ACCOUNT, "Sign in again")?.disabled, true);
  assert.equal(await isOff(kept.container, ACCOUNT, "Sign in again"), true);
});

test("each account's own name tells its controls apart", async () => {
  const page = await drawStep(
    withAccounts(
      { ...main, account: "account-1", name: "Chat" },
      { ...main, account: "account-2", name: "Chat 2" },
      { ...main, account: "account-3", display_name: "Chat 3", name: "" }
    )
  );
  for (const name of ["Chat", "Chat 2", "Chat 3"]) {
    buttonIn(page.container, `More for ${name}`);
  }
});

test("WhatsApp takes another account only when its registration permits several", async () => {
  const one = await drawStep(chat);
  assert.equal(one.adds(), false);
  const many = await drawStep(severalNumbers);
  assert.equal(many.adds(), true);
  for (const { name, title } of severalNumbers.accounts) {
    assert.ok(title !== undefined);
    const line = lineOf(many.container, title);
    assert.ok(line.textContent.includes(name), "its number stands beside it");
  }
});

test("a chosen numeric title is kept in the row and its actions", async () => {
  const page = await drawStep(
    withAccounts({ ...main, name: "Chat", title: "2026" })
  );
  assert.deepEqual(accountsIn(page.container), ["2026"]);
  await page.choose("2026", "Rename");
  assert.equal(dialog().querySelector("input")?.value, "2026");
});

/** The row of one account last checked so many minutes ago. */
const checkedAt = (minutes: number) =>
  withAccounts({
    ...main,
    checked_at: new Date(NOW - minutes * 60_000).toISOString(),
  });

test("Check now asks the account's worker, and no answer is said until there is a newer check", async () => {
  let checked = false;
  const page = await drawStep(checkedAt(5), { checks: () => ({ checked }) });
  const says = () => lineOf(page.container, ACCOUNT).textContent;
  assert.match(says(), /Connected.*Checked 5 minutes ago/u);
  await page.fix(ACCOUNT, "Check now");
  await vi.waitFor(() => {
    assert.match(
      says(),
      /Connected.*Couldn't check just now\. Last checked 5 minutes ago\./u
    );
  });
  assert.deepEqual(page.asked(), [
    ["connect::steps::check", { account: "main", service: ROW.id }],
  ]);
  checked = true;
  page.listNext(checkedAt(0));
  await page.fix(ACCOUNT, "Check now");
  await vi.waitFor(() => {
    assert.match(says(), /Connected.*Checked just now/u);
  });
});

test("a sign-in that ends well is said with the phone number, and without it on a shared screen", async () => {
  const done: StepShown = { account: "main", done: { name: PHONE } };
  const open = await drawStep(ROW, { steps: [done] });
  await open.add();
  await vi.waitFor(() => {
    assert.equal(open.saidNow(), `Connected as ${PHONE}.`);
  });
  await broadcast();
  const live = await drawStep(ROW, { steps: [done] });
  await live.add();
  await vi.waitFor(() => {
    assert.equal(live.saidNow(), "Connected.");
  });
});

test("a phone number typed in a step goes when the console goes on a stream; a password stays", async () => {
  const page = await drawStep(ROW, {
    steps: [
      {
        account: "main",
        ask: [
          { kind: "phone", label: "Phone number", name: "phone" },
          { kind: "password", label: "Two-step password", name: "password" },
        ],
        sign_in_id: "si-1",
      },
    ],
  });
  await page.add();
  field("phone").value = "+4179555";
  field("password").value = "typed-already";
  await broadcast();
  assert.equal(field("phone").value, "");
  assert.equal(field("password").value, "typed-already");
});
