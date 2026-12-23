// What the pages say about the functions a person approved for the rest of a chat.
import { alwaysId } from "./always.ts";
import type { Always } from "./always.ts";
import { escape, page, paragraph } from "./document.ts";
import { ALWAYS_PATH, DECIDE_PATH } from "./place.ts";
import { said, visible } from "./shown.ts";

/** When such an approval ends by itself. */
export const ENDS =
  "This lasts until you take it back or the approval gate restarts, as it does with every update. That can be several times a day. Then you are asked again.";

const MINUTE = 60_000;
const UNITS = [
  ["day", 24 * 60 * MINUTE],
  ["hour", 60 * MINUTE],
  ["minute", MINUTE],
] as const;

/** How long ago, in its largest whole unit: the person's own clock is not known here. */
export const ago = (since: number, now: number) => {
  for (const [unit, size] of UNITS) {
    const count = Math.floor((now - since) / size);
    if (count >= 1) {
      return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
    }
  }
  return "just now";
};

/** iii's own name for the namespace calls run in when nobody names another. */
const USUAL = "default";

const entry = (each: Always, now: number) => {
  const chat = each.chat === "" ? "A chat without a name" : said(each.chat);
  const { namespace = USUAL } = each;
  const place = namespace === USUAL ? "" : ` · runs in ${visible(namespace)}`;
  return `<li><strong>${escape(visible(each.function_id))}</strong><br>${escape(`${chat} · allowed ${ago(each.granted_at, now)}${place}`)}<form method="post" action="${ALWAYS_PATH}"><button name="always" value="${alwaysId(each)}">Take back</button></form></li>`;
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

export const alwaysEnded = (functionId: string) =>
  page(
    200,
    "Taken back",
    `${paragraph(`The next call of ${visible(functionId)} in that chat asks you again. A call that already started is not stopped.`)}${back}`
  );
export const alwaysWasOver = page(
  200,
  "It was over already",
  `${paragraph("Calls of that function in that chat ask you again.")}${back}`
);
export const alwaysNotEnded = page(
  502,
  "Not known whether it was taken back",
  `${paragraph("No clear answer came back, so later calls may still run without asking. Look at the list again.")}${back}`
);
