// The list a coding agent's key is held to, as a page of connect's own asks for it: a box per group
// (agent-key-groups.ts) over the exact ids. The ids are the form's one field; a box only puts its
// group's ids in and takes them out, and shows how much of the group the ids hold.
import { FUNCTION_GROUPS } from "./agent-key-groups.ts";
import type { FunctionGroup } from "./agent-key-groups.ts";
import { escape } from "./pages.ts";

export const LIST_STYLE =
  "h3{font-size:.875rem;font-weight:500;margin:1rem 0 .25rem}label.group{align-items:flex-start;padding:.5rem 0}label.group input{margin-top:.125rem}label.group small{display:block;font-size:.8125rem;color:var(--muted-foreground)}summary{cursor:pointer;margin:.5rem 0}";

/** For a page's script that has `byId`: `named()` reads the ids, `drawList()` draws the boxes anew. */
export const LIST_SCRIPT = `
const boxes = [...document.querySelectorAll("[data-ids]")], idsOf = (box) => box.dataset.ids.split(" ");
const named = () => byId("functions").value.split("\\n").map((line) => line.trim()).filter((line) => line !== "");
const drawList = () => {
  const all = new Set(named());
  let grouped = 0;
  for (const box of boxes) {
    const ids = idsOf(box), held = ids.filter((id) => all.has(id)).length;
    box.checked = held === ids.length;
    box.indeterminate = held > 0 && held < ids.length;
    grouped += held;
  }
  const other = all.size - grouped;
  byId("count").textContent = all.size + (all.size === 1 ? " function" : " functions") + (other > 0 ? ", " + other + " in no group above" : "");
};
for (const box of boxes) box.addEventListener("change", () => {
  const all = new Set(named());
  for (const id of idsOf(box)) { if (box.checked) all.add(id); else all.delete(id); }
  byId("functions").value = [...all].join("\\n");
  drawList();
});
byId("functions").addEventListener("input", drawList);
drawList();
`;

const box = ({ about, functions, title }: FunctionGroup) =>
  `<label class="check group"><input type="checkbox" data-ids="${escape(functions.join(" "))}"><span>${escape(title)}<small>${escape(about)}</small></span></label>`;

const boxes = (personal: boolean) =>
  FUNCTION_GROUPS.filter((group) => group.personal === personal)
    .map(box)
    .join("");

/** The boxes and the ids behind them, with `functions` in the list to begin with. */
export const listFields = (functions: readonly string[] = []) => `
<h3>Public</h3>${boxes(false)}
<h3>Yours</h3><p class="muted">A web page can try to trick an agent into passing on what it reads here. Tick only what this agent needs.</p>${boxes(true)}
<details><summary>Exact list: <span id="count"></span></summary><label for="functions">One full function id per line<textarea id="functions" name="functions" rows="8" spellcheck="false" autocapitalize="off" autocomplete="off" aria-describedby="unchecked" placeholder="swiss-open-data::holidays::list">${escape(functions.join("\n"))}</textarea></label><p class="muted" id="unchecked">The names aren’t checked. A mistyped one opens nothing.</p></details>`;
