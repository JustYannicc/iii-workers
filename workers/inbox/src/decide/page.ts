// What the pages say about held calls. Everything a call holds is shown as text.
import {
  ago,
  alwaysSection,
  endOf,
  ENDS,
  lasting,
  timeOf,
} from "./always-page.ts";
import type { Always } from "./always.ts";
import { escape, page, paragraph } from "./document.ts";
import type { Page } from "./document.ts";
import { isOutside } from "./gate.ts";
import type { Answer, HeldCall, Told } from "./gate.ts";
import { DECIDE_PATH, heldId } from "./place.ts";
import { nameGiven, said, visible } from "./shown.ts";
import type { Blocked, Notable, Shown } from "./shown.ts";
import { asking } from "./sign-in-page.ts";
import type { Asked } from "./sign-in-page.ts";

export const notHere = page(403, "Not available here", "");
// What the person sent just now did nothing. What they sent before is not known here.
const didNothing = (status: number, why: string) =>
  page(
    status,
    "This page could not take your answer",
    paragraph(
      `${why} What you just sent did nothing. If you answered here before, that answer may have counted. Open the link again to see whether it is still waiting.`
    )
  );
export const notFromHere = didNothing(
  403,
  "A decision has to come from this page."
);
export const usedUp = didNothing(409, "This page is no longer valid.");
export const notProven = didNothing(
  403,
  "Your fingerprint or PIN was not confirmed for this call."
);
export const gone = page(
  404,
  "This is no longer waiting",
  paragraph("It was decided already, or the agent stopped.")
);
export const unavailable = page(
  503,
  "Can't read what is waiting",
  paragraph(
    "Try again in a moment. If you answered before, this page can't say what became of it."
  )
);
/** An answer that was not sent, since the call could not be read again right before. */
export const notSent = page(
  503,
  "This answer was not sent",
  paragraph(
    "The approval gate can't be read right now. If it was allowed before, it may have run. Open the link again in a moment."
  )
);
export const missing = page(404, "No such page", "");

const WHY: Record<Blocked, string> = {
  credential:
    "Part of it looks like a password or key and is hidden, so you can't see everything that would run.",
  cut: "It is too long to show in full.",
  folder: "It asks for access to a folder, which can't be allowed here.",
  not_held:
    "The approval gate has no copy of this call that matches its record, so it can't confirm what would run. It restarted, the call waited too long, or something changed the record.",
  number: "It holds a number too large to show exactly.",
  question:
    "It asks something else than whether this may run, and this page can't show that yet.",
  rewritten:
    "Something changed the record of this call since it was asked, so it can't be trusted.",
  started: "",
};

/** Said before the text, since in a long one its marks are easily read past. */
const LOOK: Record<Notable, string> = {
  break:
    "It has a character that starts a new line in some programs, though not here. It is written out, such as [U+000D].",
  gap: "A line has so many spaces that what follows them would be out of sight. They are counted where they stand.",
  letters:
    "It has letters or signs that look like others. Each has its number beside it, such as [U+0430], so a name with one is not the name it looks like.",
  right_to_left:
    "It has letters that are written from right to left. Around them the order on this page can differ from the order that is sent.",
  unseen:
    "It has characters nobody sees. Each is written out, such as [U+200B].",
};

const place = ({ implicit_namespace: usual, namespace }: HeldCall) =>
  namespace !== undefined && namespace !== usual
    ? visible(namespace)
    : undefined;

const entry = (name: string, text: string | undefined) =>
  text === undefined ? "" : `<dt>${escape(name)}</dt><dd>${escape(text)}</dd>`;

const linkTo = ({ function_call_id: call, session_id: session }: HeldCall) =>
  `${DECIDE_PATH}/${heldId(session, call)}`;

const titleOf = (held: HeldCall) =>
  held.summary === undefined ? visible(held.function_id) : said(held.summary);

/** In a list, where nothing else says who asks. */
const lineOf = (held: HeldCall) =>
  isOutside(held)
    ? `${titleOf(held)} (asked with a key, not by iii's own agent)`
    : titleOf(held);

const NUMBER = new Intl.NumberFormat("en");
const counted = (count: number, one: string) =>
  `${NUMBER.format(count)} ${one}${count === 1 ? "" : "s"}`;

/** A value, each line of a longer one with its number: one that wraps is not taken for two. */
const valueOf = ({ name, size, text }: Shown["lines"][number]) => {
  const lines = text.split("\n");
  return `<dt>${escape(name)}${size === undefined ? "" : ` <span>(${counted(size.lines, "line")}, ${counted(size.characters, "character")})</span>`}</dt><dd>${
    lines.length === 1
      ? escape(text)
      : `<ol class="text">${lines.map((line) => `<li>${escape(line)}</li>`).join("")}</ol>`
  }</dd>`;
};

const entries = (lines: Shown["lines"]) =>
  `<dl>${lines.map(valueOf).join("")}</dl>`;

/** What the call holds, or that the gate can't say. */
const contents = (held: HeldCall, { lines, notable }: Shown) => {
  const folder = held.access_request;
  if (held.kind === "filesystem_access" && folder !== undefined) {
    return `<h2>The folder it asks for</h2><dl>${entry("Folder", visible(folder.requested_root))}${entry("Tried to open", folder.attempted_path === undefined ? undefined : visible(folder.attempted_path))}</dl>`;
  }
  if (held.arguments === undefined) {
    return `<h2>What it would send</h2>${paragraph("Not known: the approval gate can't say any more.")}`;
  }
  const look =
    notable.length === 0
      ? ""
      : `<div class="note">${notable.map((each) => paragraph(LOOK[each])).join("")}</div>`;
  return `<h2>Exactly what it would send</h2>${look}${lines.length === 0 ? paragraph("Nothing: it takes no values.") : entries(lines)}`;
};

const MINUTE = 60_000;
/** How long whoever asked from outside may be silent before the page says so. */
const SILENT_MS = 10 * MINUTE;

/**
 * Who asks from outside, with what the caller only claims kept apart from the worker it came in through. The
 * engine names that worker, which is no proof: see the README.
 */
const asker = (held: HeldCall, now: number) => {
  const { asked_by, asked_by_id, expires_at, held_by, last_heard_at } = held;
  const isWaiting = held.approved !== true;
  const silent =
    last_heard_at === undefined || !isWaiting ? 0 : now - last_heard_at;
  return `<h2>Who asks</h2>${paragraph("Another program asks with a key, not iii's own agent. iii can't tell which chat it comes from, if any.")}<dl>${entry("Came in through", held_by === undefined ? "Not stated" : said(held_by))}${entry("Name it gave, not checked", asked_by === undefined ? "None" : `“${nameGiven(asked_by)}”`)}${entry("Key it named, not checked", asked_by_id === undefined ? "None" : `“${nameGiven(asked_by_id)}”`)}${entry("Asked", ago(held.pending_at, now))}${expires_at === undefined || !isWaiting ? "" : `<dt>Waits until</dt><dd>${timeOf(expires_at, now)}</dd>`}</dl>${silent < SILENT_MS ? "" : paragraph(`The agent hasn't asked about it for ${lasting(silent)}. The call would still run.`)}<h2>What it would do</h2>`;
};

const details = (held: HeldCall, shown: Shown, now: number) =>
  `${isOutside(held) ? asker(held, now) : ""}<dl>${entry("Asked by", held.asked_by === undefined || isOutside(held) ? undefined : said(held.asked_by))}${entry("Account", held.account === undefined ? "Not stated" : said(held.account))}${entry("Function", visible(held.function_id))}${entry("Runs in", place(held))}</dl>${contents(held, shown)}`;

/** What may differ from the message that led here, or from the page that was open. */
const news = (held: HeldCall, reached: "changed" | "opened") => {
  const folder = held.access_request;
  const lines = [
    ...(reached === "changed"
      ? [
          "What waits here is no longer what your page showed, so that answer decided nothing. Below is what it asks now. If it was allowed before, it may have run.",
        ]
      : []),
    ...(held.kind === "filesystem_access" && folder !== undefined
      ? [
          `This call now also asks for access to ${visible(folder.requested_root)}. If you already answered about the call itself, this is a new question.`,
        ]
      : []),
  ];
  return lines.length === 0
    ? ""
    : `<div class="note">${lines.map(paragraph).join("")}</div>`;
};

/** One token for one answer, and what the device signs for each Allow it takes. */
export interface Offer {
  readonly token: string;
  readonly allow?: Asked;
  readonly always?: Asked;
}

/** iii's function for a click or typing in its browser. What a click sets off, the gate can't tell. */
const CLICK = "browser::act";

/** What the wider answer covers, said before it can be given. */
const always = (held: HeldCall, asked: Asked) =>
  `<p>Or stop being asked: every later call of ${escape(visible(held.function_id))} in this chat then runs without asking, whatever it does, also when it sends, buys or deletes something.${held.function_id === CLICK ? " That is every click and key press on every website, payment pages too." : ""} ${ENDS}</p><button name="decision" value="always" ${asking(asked)}>Allow in this chat from now on</button>`;

/** The answers, or after an answer that was not sent a link to them: a late second tap decides nothing. */
const answers = (held: HeldCall, offer: Offer | undefined) => {
  if (offer === undefined) {
    return `<p><a href="${linkTo(held)}">Answer this</a></p>`;
  }
  const allow =
    offer.allow === undefined
      ? ""
      : `<button name="decision" value="allow" ${asking(offer.allow)}>Allow once</button>${offer.always === undefined ? "" : always(held, offer.always)}`;
  return `<form method="post" action="${DECIDE_PATH}"><input type="hidden" name="token" value="${escape(offer.token)}"><button name="decision" value="deny">Deny</button>${allow}</form>`;
};

const RUNNING =
  "This was allowed. It runs now, unless a last check stops it. It will not be repeated. Open the link again to see how it ended.";

const NO_ANSWER =
  "This is marked as allowed, and no answer came back. It may have run, may still be running, or never started. It will not be repeated. Check the result where it would show.";
/** iii's agent can wait for good for a call whose release was lost. The gate takes no second Allow for it. */
const STILL_WAITS =
  "If its chat doesn't go on, you can deny it. If it never started, the agent is told no and can continue. If it is still running, a Deny does not stop it. Nothing that already ran is taken back.";

/** One held call, with Allow only when all of it is on the page. Without an offer it changed under an open page. */
export const heldPage = (
  held: HeldCall,
  shown: Shown,
  now: number,
  offer?: Offer
): Page => {
  const reached = offer === undefined ? "changed" : "opened";
  if (shown.blocked.includes("started")) {
    // The gate itself runs a call from outside, and takes no further answer for it.
    const [note, no] = isOutside(held)
      ? [paragraph(RUNNING), ""]
      : [
          `${paragraph(NO_ANSWER)}${paragraph(STILL_WAITS)}`,
          answers(held, offer),
        ];
    return page(
      200,
      titleOf(held),
      `${news(held, reached)}<div class="note">${note}</div>${details(held, shown, now)}${no}`
    );
  }
  const reasons = shown.blocked.map((why) => WHY[why]);
  const blocked =
    reasons.length === 0
      ? ""
      : `<div class="note">${reasons.map(paragraph).join("")}${paragraph("It can only be denied.")}</div>`;
  return page(
    200,
    titleOf(held),
    `${news(held, reached)}${details(held, shown, now)}${blocked}${answers(held, offer)}`
  );
};

const EITHER = "It may wait for you, or may already have been allowed.";
const ELSEWHERE =
  "If it waits, decide it from a terminal, or update Inbox to the approval gate's version.";
/** A link to a call the gate describes in a way this page can't read. */
export const notReadable = page(
  200,
  "This page can't show it",
  paragraph(
    `The approval gate lists a call in a way this page does not know, and this may be it. ${EITHER} There is nothing safe to answer here. ${ELSEWHERE}`
  )
);

const MOST_LINKS = 200;

/** The newest first, and how many more there are. */
const links = (held: readonly HeldCall[]) =>
  `<ul>${held
    .toSorted((one, other) => other.pending_at - one.pending_at)
    .slice(0, MOST_LINKS)
    .map(
      (each) => `<li><a href="${linkTo(each)}">${escape(lineOf(each))}</a></li>`
    )
    .join(
      ""
    )}</ul>${held.length > MOST_LINKS ? paragraph(`${held.length - MOST_LINKS} older ones are not listed here.`) : ""}`;

/** What waits, and what goes through without asking; each undefined when it can't be read. */
export const listPage = (
  held: readonly HeldCall[] | undefined,
  granted: readonly Always[] | undefined,
  now: number,
  more: {
    /** How many the gate lists that this page can't read. */
    readonly unreadable: number;
    /** What to say of the devices that decide, as `deviceSection` writes it. */
    readonly devices: string;
    /** What a restart ended, as `lostSection` writes it. */
    readonly lost: string;
  }
): Page => {
  const running = alwaysSection(granted, now);
  if (held === undefined) {
    return page(
      503,
      "Can't read what is waiting",
      `${paragraph("Try again in a moment.")}${running}${more.devices}`
    );
  }
  const waiting = held.filter((each) => each.approved !== true);
  const allowed = held.filter((each) => each.approved === true);
  const outside = allowed.filter(isOutside);
  const released = allowed.filter((each) => !isOutside(each));
  // The gate itself runs a call from outside, so it knows this one runs.
  const started =
    outside.length === 0
      ? ""
      : `<h2>Allowed, not finished</h2>${links(outside)}`;
  const unknown =
    released.length === 0
      ? ""
      : `<h2>Allowed, not known whether it ran</h2>${paragraph("Check the result where it would show. If a chat doesn't go on, open its call here and deny it. If it didn't run, ask the chat again.")}${links(released)}`;
  const { lost, unreadable } = more;
  const hidden =
    unreadable === 0
      ? ""
      : `<div class="note">${paragraph(`${unreadable === 1 ? "The approval gate lists one call" : `The approval gate lists ${unreadable} calls`} that this page can't read. ${unreadable === 1 ? EITHER : "Each may wait for you, or may already have been allowed."} ${ELSEWHERE}`)}</div>`;
  const rest = `${hidden}${lost}${started}${unknown}${running}${more.devices}`;
  if (waiting.length > 0) {
    return page(200, "Waiting for you", `${links(waiting)}${rest}`);
  }
  return page(
    200,
    unreadable === 0
      ? "Nothing is waiting"
      : "Not known whether anything waits",
    rest
  );
};

const notKnownWhetherItRan = (held: HeldCall, more: string) =>
  page(
    502,
    "Not known whether it ran",
    paragraph(
      `You allowed it and no clear answer came back. It may have run, may still be running, or never started. Nothing is repeated. Check the result where it would show. ${
        isOutside(held)
          ? "If that doesn't come, open the link again."
          : "If the chat doesn't go on, open the link again and deny it there. If it didn't run, ask the chat again."
      }`
    ) + more
  );
const denyNotKnown = page(
  502,
  "Not known whether your no arrived",
  paragraph(
    "Your answer did not run it. Open the link again to see whether it is still waiting."
  )
);

/** What became of "from now on", when that was asked for. */
const wider = (
  answer: Answer,
  { always: counts, outcome }: Told,
  now: number
) => {
  if (answer !== "always") {
    return "";
  }
  if (counts) {
    return `<p>Later calls of this function in this chat run without asking. This ends ${endOf(now, now)}, or before when you take it back or the approval gate restarts. <a href="${DECIDE_PATH}">See what runs without asking</a></p>`;
  }
  return outcome === "unknown"
    ? `<p>Whether later calls run without asking isn't known either. <a href="${DECIDE_PATH}">See what does</a></p>`
    : paragraph("Later calls of this function still ask.");
};

/** What the person is told after their answer. */
export const outcomePage = (
  answer: Answer,
  told: Told,
  held: HeldCall,
  now: number
): Page => {
  const { outcome } = told;
  const decision = answer === "deny" ? "deny" : "allow";
  const more = wider(answer, told, now);
  if (outcome === "settled" && isOutside(held)) {
    return decision === "allow"
      ? page(
          200,
          "Allowed",
          paragraph(
            "This one call is running now. Whoever asked can pick up what the approval gate kept of the result, for up to a day after it ended, unless the gate restarts. Nothing tells them that it is there. Open the link again to see how it ended."
          )
        )
      : page(
          200,
          "Denied",
          paragraph("It will not run. A Deny is for this call alone.")
        );
  }
  if (outcome === "settled") {
    return decision === "allow"
      ? page(
          200,
          "Allowed",
          paragraph(
            "This one call was released. How it went is in the agent's conversation."
          ) + more
        )
      : page(
          200,
          "Denied",
          // The call may have been allowed elsewhere before this answer, so "it did not run" is not
          // known here.
          `${paragraph(
            "The agent was told no, and your answer ran nothing. If it was allowed before, or asked for a folder, part of it may already have run: the agent's conversation shows it."
          )}<p>A Deny is for this call alone. <a href="${DECIDE_PATH}">See what runs without asking</a></p>`
        );
  }
  if (outcome === "waiting") {
    return page(
      200,
      "Allowed, and it needs another answer",
      paragraph(
        "It asks for something more, such as access to a folder. You get another message, and the same link shows it."
      ) + more
    );
  }
  if (outcome === "already_settled") {
    return page(
      409,
      "Already decided",
      paragraph(
        "Your answer changed nothing: this was no longer waiting. If it was allowed before, it may have run."
      )
    );
  }
  if (outcome === "refused") {
    return page(
      409,
      "This answer ran nothing",
      paragraph(
        "The approval gate did not take it. The call may have changed or may not be allowed any more. If it was allowed before, it may have run. Open the link again."
      )
    );
  }
  return decision === "allow" ? notKnownWhetherItRan(held, more) : denyNotKnown;
};
