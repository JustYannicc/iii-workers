// What the pages say about the functions a person approved for the rest of a chat.
import { ALWAYS_MS, alwaysId } from "./always.ts";
import type { Always } from "./always.ts";
import { escape, page, paragraph } from "./document.ts";
import { ALWAYS_PATH, DECIDE_PATH } from "./place.ts";
import { said, visible } from "./shown.ts";

/** When such an approval ends by itself. */
export const ENDS =
  "This lasts 12 hours at most, and less when you take it back or the approval gate restarts, as it does with every update. Then you are asked again.";

const MINUTE = 60_000;
const UNITS = [
  ["day", 24 * 60 * MINUTE],
  ["hour", 60 * MINUTE],
  ["minute", MINUTE],
] as const;

/** A length of time in its largest whole unit. Empty when it is under a minute. */
export const lasting = (milliseconds: number) => {
  for (const [unit, size] of UNITS) {
    const count = Math.floor(milliseconds / size);
    if (count >= 1) {
      return `${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  }
  return "";
};

/** How long ago: the person's own clock is not known here. */
export const ago = (since: number, now: number) => {
  const time = lasting(now - since);
  return time === "" ? "just now" : `${time} ago`;
};

/** How long from now. */
const ahead = (until: number, now: number) => {
  const time = lasting(until - now);
  return time === "" ? "in a moment" : `in ${time}`;
};

/** A time to come. The page's script writes it in the person's own time. */
export const timeOf = (until: number, now: number) =>
  `<time datetime="${new Date(until).toISOString()}">${ahead(until, now)}</time>`;

/** When one given at this time ends. */
export const endOf = (given: number, now: number) =>
  timeOf(given + ALWAYS_MS, now);

/** iii's own name for the namespace calls run in when nobody names another. */
const USUAL = "default";

/** The most of a chat's title: whoever writes the chat chooses it, and Take back stays in sight. */
const SHOWN_TITLE = /^.{0,120}/su;
const titleOf = (chat: string) => {
  const title = said(chat);
  const [start = ""] = SHOWN_TITLE.exec(title) ?? [];
  return start.length < title.length ? `${start}…` : title;
};

const line = (name: string, text: string) =>
  `<dt>${name}</dt><dd>${escape(text)}</dd>`;

const entry = (each: Always, now: number) => {
  const { namespace = USUAL } = each;
  const chat = each.chat === "" ? "Has no name" : titleOf(each.chat);
  const place = namespace === USUAL ? "" : line("Runs in", visible(namespace));
  return `<li><strong>${escape(visible(each.function_id))}</strong><dl>${line("Allowed", ago(each.granted_at, now))}<dt>Ends</dt><dd>${endOf(each.granted_at, now)}</dd>${place}${line("Chat", chat)}</dl><form method="post" action="${ALWAYS_PATH}"><button name="always" value="${alwaysId(each)}">Take back</button></form></li>`;
};

/** What goes through without asking. Undefined when it can't be read, which is said. */
export const alwaysSection = (
  granted: readonly Always[] | undefined,
  now: number
) => {
  const title = "<h2>Runs without asking</h2>";
  if (granted === undefined) {
    return `${title}${paragraph("Can't be read right now. Open this page again in a moment.")}`;
  }
  return granted.length === 0
    ? ""
    : `${title}${paragraph(`You allowed these for the rest of a chat. ${ENDS}`)}<ul>${granted.map((each) => entry(each, now)).join("")}</ul>`;
};

const back = `<p><a href="${DECIDE_PATH}">Back to the list</a></p>`;

/** No approval for the chat is left. That the next call asks holds for a function in the gate's always_ask. */
export const alwaysEnded = (functionId: string) =>
  page(
    200,
    "Taken back",
    `${paragraph(`The next call of ${visible(functionId)} in that chat asks you again. A call that already started is not stopped.`)}${back}`
  );
/** The same function can be approved twice in one chat, from here and from a terminal. */
export const alwaysAnother = (functionId: string) =>
  page(
    200,
    "Taken back, but another one still counts",
    `${paragraph(`${visible(functionId)} was approved for the rest of that chat a second time, so its calls still run without asking. Take that one back too.`)}${back}`
  );
export const alwaysWasOver = page(
  200,
  "It was over already",
  `${paragraph("That approval no longer counted. The list shows what still runs without asking.")}${back}`
);
export const alwaysNotEnded = page(
  502,
  "Not known whether it was taken back",
  `${paragraph("No clear answer came back, so later calls may still run without asking. Look at the list again.")}${back}`
);
