import { LIST_SCRIPT, listFields } from "./agent-key-list-view.ts";
// The page where a person changes the list a coding agent's key is held to. The key itself is not
// part of it: connect keeps only its digest, and the agent goes on using the key it has.
import { scriptedPage } from "./agent-key-view.ts";
import { escape } from "./pages.ts";
import type { PageResponse } from "./pages.ts";

const SCRIPT = `
const byId = (id) => document.getElementById(id);
const form = byId("change"), said = byId("said");
const say = (text) => { said.textContent = text; said.hidden = text === ""; };
${LIST_SCRIPT}
form.hidden = false;
addEventListener("pageshow", (event) => { if (event.persisted) location.reload(); });
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("button");
  if (named().length === 0) { say("Tick at least one box. To take everything away, revoke the key on the Coding agents page."); return; }
  button.disabled = true;
  say("");
  try {
    const response = await fetch(location.pathname, { method: "POST", body: new URLSearchParams(new FormData(form)), redirect: "error" });
    const answer = await response.json();
    // Only connect's own answers say what became of the list: iii's http worker answers a timeout itself.
    if (typeof (response.ok ? answer.saved : answer.reason) !== "string") throw new Error("not connect's answer");
    if (!response.ok) { say(answer.reason); button.disabled = false; button.focus(); return; }
    form.hidden = true;
    say(answer.saved);
  } catch {
    say("No answer came back, so the list may or may not have changed. Reload this page to see it.");
  }
  said.focus();
});
`;

export const changeListPage = (
  client: {
    readonly functions: readonly string[];
    readonly id: string;
    readonly label: string;
    /** Which list this page shows, so a change made elsewhere meanwhile is not written over. */
    readonly mark: string;
  },
  token: string,
  nonce: string
): PageResponse =>
  scriptedPage(
    "Change what a key may use",
    `<h1>What ${escape(client.label)} may use</h1>
<form id="change" autocomplete="off" hidden><input type="hidden" name="token" value="${escape(token)}"><input type="hidden" name="client" value="${escape(client.id)}"><input type="hidden" name="was" value="${escape(client.mark)}"><input type="hidden" name="limit" value="only">
${listFields(client.functions)}
<button class="button" type="submit">Save</button></form>
<p class="note" id="said" role="alert" tabindex="-1" hidden></p>
<noscript><p class="note">This page needs JavaScript.</p></noscript>
<p class="muted">The key stays the same, so nothing changes in the agent’s settings. It only reads, whatever you tick.</p>`,
    SCRIPT,
    nonce
  );
