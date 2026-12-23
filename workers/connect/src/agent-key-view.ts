// What the coding agent key page shows, and the script that makes the key in the person's browser.
// This script and the one that changes a key's list (agent-key-edit-view.ts) are the only ones on
// connect's pages that do more than close their tab: each runs under a nonce of its answer alone, may
// call only this address, and its page can be neither framed nor posted from elsewhere.
import { LIST_SCRIPT, LIST_STYLE, listFields } from "./agent-key-list-view.ts";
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
${LIST_SCRIPT}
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
  try { await navigator.clipboard.writeText(byId(button.dataset.copy).textContent); button.textContent = "Copied"; }
  catch { button.textContent = "Select it and copy"; }
});
`;

const STYLE = `<style>[hidden]{display:none!important}h2{font-size:.875rem;font-weight:500;margin:1.5rem 0 .375rem}pre{background:var(--muted);border-radius:calc(var(--radius) - 4px);padding:.625rem .75rem;margin:0 0 .5rem;white-space:pre-wrap;user-select:all}[tabindex]:focus{outline:none}fieldset{border:0;margin:0 0 .75rem;padding:0}legend{padding:0;font-weight:500}label.check{font-weight:400}textarea{font-family:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,monospace}${LIST_STYLE}</style>`;

/** A block the script fills in, `{key}` standing for the key, with a button that copies it. */
const block = (id: string, text: string) =>
  `<pre><code id="${id}" data-with="${escape(text)}"></code></pre><p><button class="button" type="button" data-copy="${id}">Copy</button></p>`;

const body = (
  endpoint: string,
  token: string
) => `<h1>Create a key for a coding agent</h1>
<form id="make" hidden><input type="hidden" id="token" name="token" value="${escape(token)}"><label for="label">Label<input id="label" name="label" autocomplete="off" maxlength="200" placeholder="Claude Code on my laptop"></label>
<fieldset><legend>What it may use</legend>
<label class="check"><input type="radio" name="limit" value="all" checked>Everything the door can read</label>
<label class="check"><input type="radio" name="limit" value="only">Only what I tick</label>
<div id="list" hidden>${listFields()}</div>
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
<p class="muted">Anyone with a key can read what it may use, and with everything that is all your connected accounts can read. It changes nothing. Use one key per agent, so you can revoke each on the Coding agents page.</p>`;

/** A page of connect's own that runs `script`, and nothing else, under this answer's nonce. */
export const scriptedPage = (
  title: string,
  shown: string,
  script: string,
  nonce: string
): PageResponse => {
  const made = page(
    200,
    title,
    `${STYLE}${shown}<script nonce="${nonce}">${script}</script>`
  );
  return {
    ...made,
    headers: {
      ...made.headers,
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    },
  };
};

export const makeKeyPage = (
  endpoint: string,
  /** What the page's answer must carry (page-tokens.ts). */
  token: string,
  nonce: string
): PageResponse =>
  scriptedPage(
    "Create a key for a coding agent",
    body(endpoint, token),
    SCRIPT,
    nonce
  );

/** Why no key can be made, or a key's list not be changed. */
export const refusedPage = (status: number, reason: string): PageResponse =>
  page(
    status,
    "Not possible here",
    `<h1>Not possible here</h1><p>${escape(reason)}</p><p class="muted">You can close this tab.</p>`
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

/** What it reads back once what was asked is done: for a key where it is saved, never the key. */
export const saved = (where: string) => json(200, { saved: where });
