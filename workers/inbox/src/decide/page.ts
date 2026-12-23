// The page itself: plain HTML without scripts, readable on a phone. Everything a call holds is
// shown as text.
import type { HeldCall, Outcome } from "./gate.ts";
import { DECIDE_PATH, heldId } from "./place.ts";
import { said, visible } from "./shown.ts";
import type { Blocked, Shown } from "./shown.ts";

export interface Page {
  readonly status: number;
  readonly html: string;
}

export const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "content-type": "text/html; charset=utf-8",
  "cross-origin-opener-policy": "same-origin",
  // The form still carries its Origin, which a browser sends as "null" under no-referrer.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
} as const;

const STYLE = `
:root{color-scheme:light dark;--ink:#1b1b1d;--muted:#5f5d58;--ground:#fbfaf7;--line:#d9d6cf;--allow:#0b6b45;--deny:#a02c22}
@media (prefers-color-scheme:dark){:root{--ink:#e8e6e1;--muted:#a3a098;--ground:#0c0c0d;--line:#33333a;--allow:#7fe3b5;--deny:#ff9a8d}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--ink);font:1rem/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:42rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 1rem;overflow-wrap:anywhere}
p{margin:0 0 1rem;overflow-wrap:anywhere}
dt{color:var(--muted);font-size:.875rem;margin-top:1rem;white-space:break-spaces;overflow-wrap:anywhere}
dd{margin:.125rem 0 0;white-space:break-spaces;overflow-wrap:anywhere}
.note{border:1px solid var(--deny);padding:.75rem 1rem;margin:1.5rem 0}
.note p:last-child{margin:0}
form{display:grid;grid-template-columns:1fr 1fr;gap:.75rem;margin-top:2rem}
button{min-height:3.25rem;font-family:inherit;font-size:1.0625rem;font-weight:600;line-height:1;color:var(--ink);background:transparent;border:2px solid var(--deny);border-radius:.375rem;cursor:pointer}
button[value=allow]{border-color:var(--allow)}
button:only-of-type{grid-column:1/-1}
a,button:focus-visible{color:var(--ink)}
:focus-visible{outline:3px solid var(--muted);outline-offset:2px}
li{margin:0 0 .75rem}ul{padding-left:1.25rem}
`;

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const page = (status: number, title: string, body: string): Page => ({
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main><h1>${escape(title)}</h1>${body}</main></body></html>`,
  status,
});

const paragraph = (text: string) => `<p>${escape(text)}</p>`;

export const notYours = page(
  403,
  "Not available here",
  paragraph("Open this from your own device on the tailnet.")
);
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
  rewritten:
    "Something changed the record of this call since it was asked, so it can't be trusted.",
  started: "",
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

const entries = (lines: Shown["lines"]) =>
  `<dl>${lines.map(({ name, text }) => entry(name, text)).join("")}</dl>`;

/** What the call holds, or that the gate can't say. */
const contents = (held: HeldCall, { lines }: Shown) => {
  const folder = held.access_request;
  if (held.kind === "filesystem_access" && folder !== undefined) {
    return `<h2>The folder it asks for</h2><dl>${entry("Folder", visible(folder.requested_root))}${entry("Tried to open", folder.attempted_path === undefined ? undefined : visible(folder.attempted_path))}</dl>`;
  }
  if (held.arguments === undefined) {
    return `<h2>What it would send</h2>${paragraph("Not known: the approval gate can't say any more.")}`;
  }
  return `<h2>Exactly what it would send</h2>${lines.length === 0 ? paragraph("Nothing: it takes no values.") : entries(lines)}`;
};

const details = (held: HeldCall, shown: Shown) =>
  `<dl>${entry("Asked by", held.asked_by === undefined ? undefined : said(held.asked_by))}${entry("Account", held.account === undefined ? "Not stated" : said(held.account))}${entry("Function", visible(held.function_id))}${entry("Runs in", place(held))}</dl>${contents(held, shown)}`;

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

/** The answers, or after an answer that was not sent a link to them: a late second tap decides nothing. */
const answers = (held: HeldCall, token: string | undefined, allow: string) =>
  token === undefined
    ? `<p><a href="${linkTo(held)}">Answer this</a></p>`
    : `<form method="post" action="${DECIDE_PATH}"><input type="hidden" name="token" value="${escape(token)}"><button name="decision" value="deny">Deny</button>${allow}</form>`;

/** One held call, with Allow only when all of it is on the page. Without a token it changed under an open page. */
export const heldPage = (
  held: HeldCall,
  shown: Shown,
  token?: string
): Page => {
  const reached = token === undefined ? "changed" : "opened";
  if (shown.blocked.includes("started")) {
    return page(
      200,
      titleOf(held),
      `${news(held, reached)}<div class="note">${paragraph("This is marked as allowed, and no answer came back. It may have run, may still be running, or never started. It will not be repeated. Check the result where it would show.")}</div>${details(held, shown)}`
    );
  }
  const reasons = shown.blocked.map((why) => WHY[why]);
  const blocked =
    reasons.length === 0
      ? ""
      : `<div class="note">${reasons.map(paragraph).join("")}${paragraph("You can only deny it here.")}</div>`;
  const allow =
    reasons.length === 0
      ? '<button name="decision" value="allow">Allow once</button>'
      : "";
  return page(
    200,
    titleOf(held),
    `${news(held, reached)}${details(held, shown)}${blocked}${answers(held, token, allow)}`
  );
};

const MOST_LINKS = 200;

/** The newest first, and how many more there are. */
const links = (held: readonly HeldCall[]) =>
  `<ul>${held
    .toSorted((one, other) => other.pending_at - one.pending_at)
    .slice(0, MOST_LINKS)
    .map(
      (each) =>
        `<li><a href="${linkTo(each)}">${escape(titleOf(each))}</a></li>`
    )
    .join(
      ""
    )}</ul>${held.length > MOST_LINKS ? paragraph(`${held.length - MOST_LINKS} older ones are not listed here.`) : ""}`;

export const listPage = (held: readonly HeldCall[]): Page => {
  const waiting = held.filter((each) => each.approved !== true);
  const released = held.filter((each) => each.approved === true);
  const unknown =
    released.length === 0
      ? ""
      : `<h2>Allowed, not known whether it ran</h2>${paragraph("Nothing to decide here. Check the result where it would show.")}${links(released)}`;
  return waiting.length === 0
    ? page(200, "Nothing is waiting", unknown)
    : page(200, "Waiting for you", `${links(waiting)}${unknown}`);
};

const NOT_KNOWN = {
  allow: page(
    502,
    "Not known whether it ran",
    paragraph(
      "You allowed it and no clear answer came back. It may have run, may still be running, or never started. Nothing is repeated. Check the result where it would show."
    )
  ),
  deny: page(
    502,
    "Not known whether your no arrived",
    paragraph(
      "Your answer did not run it. Open the link again to see whether it is still waiting."
    )
  ),
};

/** What the person is told after their answer. */
export const outcomePage = (
  decision: "allow" | "deny",
  outcome: Outcome
): Page => {
  if (outcome === "settled") {
    return decision === "allow"
      ? page(
          200,
          "Allowed",
          paragraph(
            "This one call was released. How it went is in the agent's conversation."
          )
        )
      : page(
          200,
          "Denied",
          // The call may have been allowed elsewhere before this answer, so "it did not run" is not
          // known here.
          paragraph(
            "The agent was told no, and your answer ran nothing. If it was allowed before, or asked for a folder, part of it may already have run: the agent's conversation shows it."
          )
        );
  }
  if (outcome === "waiting") {
    return page(
      200,
      "Allowed, and it needs another answer",
      paragraph(
        "It asks for something more, such as access to a folder. You get another message, and the same link shows it."
      )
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
  return NOT_KNOWN[decision];
};
