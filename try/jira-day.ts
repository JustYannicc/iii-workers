// A made-up Atlassian with two Jira sites, and connect with one account that reaches both, for the pages' walk. Every
// question goes to DAY_LOG, one line of JSON each. A line `move` on stdin moves SHOP-2 to another project. Only for a scratch engine.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

import { registerService, request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import { implement, layer, runMain, serve } from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";

import { PERMISSIONS } from "../src/items/can.ts";
import { ADA, BOB, HOME, issue, JiraSite, WORK } from "../tests/items-world.ts";

const LOG = process.env.DAY_LOG ?? "/tmp/n36-jira-day.log";
const log = (what: string, more: object) => { appendFileSync(LOG, `${JSON.stringify({ what, ...more })}\n`); };
const ok = (body: unknown): Answer => ({ body, status: 200 }) as Answer;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace("Z", "+0000");

const text = (words: string, ...marks: object[]) => ({ marks, text: words, type: "text" });
const p = (...content: object[]) => ({ content, type: "paragraph" });
const li = (...content: object[]) => ({ content, type: "listItem" });
const cell = (type: string, words: string) => ({ attrs: {}, content: [p(text(words))], type });
const doc = (...content: object[]) => ({ content, type: "doc", version: 1 });
const TEXT = doc(
  { attrs: { level: 2 }, content: [text("What happens")], type: "heading" },
  p(text("The till says "), text("*no*", { type: "strong" }), text(" and "), text("print()", { type: "code" }), text(" stops. See "), text("the photo", { attrs: { href: "https://example.com/till" }, type: "link" }), text(".")),
  { content: [li(p(text("Open the till")), { attrs: { order: 1 }, content: [li(p(text("Wait a minute")))], type: "orderedList" }), li(p(text("Press # and 1. twice")))], type: "bulletList" },
  { content: [{ content: [cell("tableHeader", "Till"), cell("tableHeader", "Since")], type: "tableRow" }, { content: [cell("tableCell", "North | door"), cell("tableCell", "Monday")], type: "tableRow" }], type: "table" },
  { attrs: { language: "text" }, content: [text("E42: <paper> out")], type: "codeBlock" },
  { attrs: { panelType: "warning" }, content: [p(text("Ask "), { attrs: { id: "bob", text: "@Bob Example" }, type: "mention" }, text(" first."))], type: "panel" }
);
const comment = (id: string, who: object, words: string, over: object = {}) => ({ author: who, body: doc(p(text(words))), created: ago(90 - Number(id)), id, updated: ago(90 - Number(id)), ...over });
const talk: Record<string, object[]> = {
  [`${WORK} 10001`]: [comment("1", BOB, "It is the paper again."), comment("2", ADA, "The customer has not paid yet.", { visibility: { type: "role", value: "Administrators" } })],
};
const at = (minutes: number, over: object = {}) => ({ created: ago(minutes + 900), updated: ago(minutes), ...over }) as never;
const work = new JiraSite([
  issue("SHOP-1", at(12, { description: TEXT, labels: ["till"], summary: "The till stops in the evening" })),
  issue("SHOP-2", at(40, { assignee: ADA, duedate: "2027-01-15", summary: "Order new paper", description: doc(p(text("Two boxes."))) })),
  issue("SHOP-3", at(700, { summary: "Sign over the door" }), "done"),
]);
const home = new JiraSite([issue("TRIP-1", at(200, { summary: "Book the train", project: { id: "20000", key: "TRIP", name: "Trip", projectTypeKey: "business" } }))]);
const sites: Record<string, JiraSite> = { [HOME]: home, [WORK]: work };

/** What SHOP-2 was called before. */
let before = "";
createInterface({ input: process.stdin }).on("line", (line) => {
  const one = work.issues.find(({ id }) => id === "10002");
  if (line === "comment") {
    const till = work.issues.find(({ id }) => id === "10001");
    talk[`${WORK} 10001`]?.push(comment("3", BOB, "New paper is in.", { created: ago(0), updated: ago(0) }));
    if (till !== undefined) Object.assign(till.fields, { updated: ago(0) });
    log("commented", {});
    return;
  }
  if (line !== "move" || one === undefined) return;
  before = one.key;
  one.key = "DESK-9";
  Object.assign(one.fields, { project: { id: "10009", key: "DESK", name: "Desk", projectTypeKey: "software" }, updated: ago(0) });
  log("moved", { from: before, to: one.key });
});

const answer = (sent: Sent): Answer => {
  if (sent.path === "/oauth/token/accessible-resources")
    return ok([HOME, WORK].map((host) => ({ id: `cloud-${host}`, name: host.split(".")[0], scopes: ["read:jira-work"], url: `https://${host}` })));
  const { host = "", rest = "" } = /^\/ex\/jira\/cloud-(?<host>[^/]+)\/rest\/api\/3(?<rest>\/.*)$/u.exec(sent.path)?.groups ?? {};
  const site = sites[host];
  log("asked", { body: sent.body, host, method: sent.method, query: sent.query, rest: rest || sent.path });
  if (site === undefined) return { body: {}, status: 404 };
  if (rest === "/search/jql") return site.search("home", "ada", sent.body);
  if (rest === "/jql/parse") return site.parse("home", sent.body);
  if (rest === "/issue/bulkfetch") return site.bulk("home", sent.body);
  if (rest === "/filter/my") return ok(host === WORK ? [{ id: "77", name: "Tills & paper" }] : []);
  if (rest === "/mypermissions") return ok({ permissions: Object.fromEntries(PERMISSIONS.map((name) => [name, { havePermission: true, key: name }])) });
  if (rest === "/label") return ok({ isLast: true, maxResults: 50, startAt: 0, total: 1, values: ["till"] });
  if (rest.startsWith("/user/assignable")) return ok([ADA, BOB]);
  if (/^\/project\/[^/]+$/u.test(rest)) return ok({ id: "10000", key: "SHOP", projectTypeKey: "software" });
  const [, name = "", part = ""] = /^\/issue\/(?<name>[^/]+)(?<part>\/.*)?$/u.exec(rest) ?? [];
  const one = site.issues.find(({ id, key }) => id === name || key === name || (host === WORK && id === "10002" && before === name));
  if (rest === "/user") return ok([ADA, BOB].find((who) => (who as { accountId: string }).accountId === sent.query?.accountId) ?? null);
  if (one !== undefined && sent.method !== "GET") {
    log("write", { body: sent.body, method: sent.method, rest });
    const body = (sent.body ?? {}) as { body?: object; fields?: Record<string, unknown>; transition?: { id: string } };
    const said = (talk[`${host} ${one.id}`] ??= []) as { id: string }[];
    const people = { ada: ADA, bob: BOB } as Record<string, unknown>;
    if (part === "/comment") { const made = { author: ADA, body: body.body, created: ago(0), id: String(500 + said.length), updated: ago(0) }; said.push(made); Object.assign(one.fields, { updated: ago(0) }); return { body: made, status: 201 } as Answer; }
    if (part === "/transitions") { Object.assign(one.fields, { ...body.fields, status: body.transition?.id === "21" ? { id: "30", name: "Done", statusCategory: { key: "done" } } : { id: "20", name: "In Progress", statusCategory: { key: "indeterminate" } }, updated: ago(0) }); return { body: null, status: 204 } as Answer; }
    if (part === "") { const { assignee, ...fields } = body.fields ?? {}; Object.assign(one.fields, fields, assignee === undefined ? {} : { assignee: assignee === null ? null : people[String((assignee as { accountId?: string }).accountId)] }, { updated: ago(0) }); return { body: null, status: 204 } as Answer; }
  }
  if (one === undefined || sent.method !== "GET") return { body: { errorMessages: ["Not there"] }, status: 404 };
  if (part === "/comment") { const all = talk[`${host} ${one.id}`] ?? []; return ok({ comments: String(sent.query?.orderBy).startsWith("-") ? all.toReversed() : all, maxResults: 50, startAt: 0, total: all.length }); }
  if (part === "/remotelink") return ok([]);
  if (part === "/transitions") return ok({ transitions: [{ fields: {}, id: "11", isAvailable: true, name: "Start", to: { name: "In Progress" } }, { fields: { resolution: { allowedValues: [{ id: "1", name: "Done" }], hasDefaultValue: false, name: "Resolution", required: true, schema: { system: "resolution", type: "resolution" } } }, id: "21", isAvailable: true, name: "Finish", to: { name: "Done" } }] });
  if (part !== "") return { body: {}, status: 404 };
  return ok({ editmeta: { fields: Object.fromEntries(["assignee", "description", "labels", "summary"].map((each) => [each, {}])) }, fields: one.fields, id: one.id, key: one.key });
};

const connected = connectAccounts("jira", "atlassian");
connected.add("home");
connected.change("home", { identity: { id: "ada", name: "ada@example.com" } });
runMain(
  Layer.mergeAll(
    connected.layer,
    serve(
      implement(registerService, ({ id }) => Effect.succeed({ service: id, sign_in_url: "http://127.0.0.1:9/connect/start" })),
      implement(request, (given) => Effect.sync(() => {
        const sent = asSent(given);
        let got: Answer;
        try { got = answer(sent); } catch (error) { log("no answer", { error: String(error).slice(0, 300), path: sent.path }); got = { body: { errorMessages: ["made-up"] }, status: 400 } as Answer; }
        return { account: "home", body: null, content_type: "application/json", headers: {}, labels: [], redirect: null, redirect_host: null, ...got } as never;
      }))
    )
  ).pipe(Layer.provide(layer({ description: "A made-up Atlassian, for a walk.", name: "connect", version: "0.0.0" })))
);
