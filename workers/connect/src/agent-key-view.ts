// What the coding agent key page shows, and the script that makes the key in the person's browser.
// It is the only script on connect's pages that does more than close its tab: it runs under a nonce of this answer alone,
// may call only this address, and the page can be neither framed nor posted from elsewhere.
import { escape, page } from "./pages.ts";
import type { PageResponse } from "./pages.ts";

export const AGENT_KEY_PATH = "/connect/agents/new";

/**
 * Makes 32 random bytes, sends them with the form, and shows them only once connect said they are
 * saved and work. Every text is set as text. The page stores nothing, and leaving it clears it.
 */
const SCRIPT = `
const byId = (id) => document.getElementById(id);
const form = byId("make"), said = byId("said"), made = byId("made");
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const say = (text) => { said.textContent = text; said.hidden = text === ""; };
const clear = () => { for (const el of made.querySelectorAll("[data-with]")) el.textContent = ""; made.hidden = true; };
form.hidden = false;
addEventListener("pagehide", clear);
addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
const only = () => { const on = form.querySelector('[value="only"]').checked; byId("list").hidden = !on; byId("functions").disabled = !on; };
form.addEventListener("change", only);
only();
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("button"), label = byId("label").value.trim();
  if (label === "") { say("Give this key a label first, such as laptop."); byId("label").focus(); return; }
  button.disabled = true;
  say("");
  const key = hex(crypto.getRandomValues(new Uint8Array(32)));
  let answer;
  try {
    const response = await fetch(location.pathname, { method: "POST", body: new URLSearchParams([...new FormData(form), ["key", key]]), redirect: "error" });
    answer = await response.json();
    // Only connect's own answers say what became of the key: iii's http worker answers a timeout itself.
    if (typeof (response.ok ? answer.saved : answer.reason) !== "string") throw new Error("not connect's answer");
    if (answer.over) { say(answer.reason); said.focus(); return; }
    if (!response.ok) { say(answer.reason); if (answer.token) byId("token").value = answer.token; button.disabled = false; button.focus(); return; }
  } catch {
    say("No answer came back, so the key may or may not have been added. Look for " + label + " on the Coding agents page, revoke it there if it is listed, then reload this page.");
    said.focus();
    return;
  }
  form.hidden = true;
  byId("saved").textContent = answer.saved;
  byId("named").textContent = label;
  for (const el of made.querySelectorAll("[data-with]")) el.textContent = el.dataset.with.replaceAll("{key}", key);
  made.hidden = false;
  byId("shown").focus();
});
for (const button of document.querySelectorAll("[data-copy]")) button.addEventListener("click", async () => {
  const shown = byId(button.dataset.copy);
  let copied = false;
  // A page at a plain http address has no navigator.clipboard, only the older copy command.
  try { await navigator.clipboard.writeText(shown.textContent); copied = true; }
  catch { getSelection().selectAllChildren(shown); copied = document.execCommand("copy"); }
  button.textContent = copied ? "Copied" : "Select it and copy";
});
`;

const STYLE =
  '<style>[hidden]{display:none!important}h2{font-size:.875rem;font-weight:500;margin:1.5rem 0 .375rem}pre{background:var(--muted);border-radius:calc(var(--radius) - 4px);padding:.625rem .75rem;margin:0 0 .5rem;white-space:pre-wrap;user-select:all}[tabindex]:focus{outline:none}fieldset{border:0;margin:0 0 .75rem;padding:0}legend{padding:0;font-weight:500}label.check{font-weight:400}textarea{font-family:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,monospace}</style>';

/** A block the script fills in, `{key}` standing for the key, with a button that copies it. */
const block = (id: string, text: string) =>
  `<pre><code id="${id}" data-with="${escape(text)}"></code></pre><p><button class="button" type="button" data-copy="${id}">Copy</button></p>`;

const body = (endpoint: string, token: string) => `${STYLE}
<h1>Create a key for a coding agent</h1>
<form id="make" hidden><input type="hidden" id="token" name="token" value="${escape(token)}"><label for="label">Label<input id="label" name="label" autocomplete="off" maxlength="200" placeholder="Claude Code on my laptop"></label>
<fieldset><legend>What it may use</legend>
<label class="check"><input type="radio" name="limit" value="all" checked>Everything the door offers</label>
<label class="check"><input type="radio" name="limit" value="only">Only these functions</label>
<div id="list" hidden><label for="functions">One full function id per line<textarea id="functions" name="functions" rows="6" spellcheck="false" autocapitalize="off" aria-describedby="unchecked" placeholder="swiss-open-data::holidays::list"></textarea></label><p class="muted" id="unchecked">The names aren’t checked. A mistyped one opens nothing.</p></div>
</fieldset>
<button class="button" type="submit">Create key</button></form>
<p class="note" id="said" role="alert" tabindex="-1" hidden></p>
<noscript><p class="note">This page makes the key in your browser, so it needs JavaScript.</p></noscript>
<section id="made" hidden>
<h2 id="shown" tabindex="-1">The key for <span id="named"></span></h2>
<p id="saved"></p>
<p>This page shows it only now.</p>
${block("key", "{key}")}
<h2>Claude Code</h2>
<p>Run this once in a terminal. Claude Code keeps the key in its own settings file.</p>
${block("claude", `claude mcp add --scope user --transport http iii ${endpoint} --header "Authorization: Bearer {key}"`)}
<h2>Codex</h2>
<p>Run this once, and set <code>III_AGENT_KEY</code> to the key wherever Codex starts.</p>
${block("codex", `codex mcp add iii --url ${endpoint} --bearer-token-env-var III_AGENT_KEY`)}
<h2>T3 Code</h2>
<p>Add an HTTP MCP server with the address <code>${escape(endpoint)}</code> and a header named <code>Authorization</code> with this value, kept as a secret:</p>
${block("t3", "Bearer {key}")}
</section>
<p class="muted">Anyone who has the key can use it. A key for everything can read what your connected accounts can read. Where this server allows it, it can also make changes without asking you. Use one key per agent, so you can revoke each on the Coding agents page.</p>`;

export const makeKeyPage = (
  endpoint: string,
  /** What the page's answer must carry (page-tokens.ts). */
  token: string,
  nonce: string
): PageResponse => {
  const made = page(
    200,
    "Create a key for a coding agent",
    `${body(endpoint, token)}<script nonce="${nonce}">${SCRIPT}</script>`
  );
  return {
    ...made,
    headers: {
      ...made.headers,
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    },
  };
};

export const noKeyPage = (status: number, reason: string): PageResponse =>
  page(
    status,
    "No key was made",
    `<h1>No key was made</h1><p>${escape(reason)}</p><p class="muted">You can close this tab.</p>`
  );

const json = (
  status: number,
  said:
    | {
        readonly reason: string;
        readonly token?: string;
        readonly over?: true;
      }
    | { readonly saved: string }
): PageResponse => ({
  body: JSON.stringify(said),
  headers: {
    "cache-control": "no-store",
    "content-type": "application/json",
    "x-content-type-options": "nosniff",
  },
  status_code: status,
});

/** What the page's own script reads back when no key was added: why, and a token to try again. */
export const answer = (status: number, reason: string, token?: string) =>
  json(status, token === undefined ? { reason } : { reason, token });

/** The same when the key may work all the same: pressing the button again would only hide that. */
export const mayWork = (reason: string) => json(500, { over: true, reason });

/** What it reads back once the key is saved and works: where it is saved, never the key. */
export const saved = (where: string) => json(200, { saved: where });
