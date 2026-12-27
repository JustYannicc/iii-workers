// Start a worker for an outside service's API on connect: copy workers/sample-service to
// workers/<id> and rename it, so the copy passes every check, registers the service with connect
// and offers <id>::items::list, and <id>::orders::place as the example of a function that spends
// on a person's approval of exactly that call, against a placeholder address until it is pointed
// at the real API.
//   pnpm new-service notion Notion ["What it does, in one sentence."]
import { isName, oneLine, requireFree, scaffold, stop } from "./scaffold.ts";

const [givenId, givenName, givenDescription] = process.argv.slice(2);
const usage =
  'usage: pnpm new-service <id> <Name> ["description"]   (id: lowercase letters, digits and dashes, as in notion; Name: what people call it, as in Notion)';
const name = givenName?.trim() ?? "";
const id = isName(givenId) && name !== "" ? givenId : stop(usage);
oneLine(name, "name");
const trimmed = givenDescription?.trim() ?? "";
const description = oneLine(
  trimmed === ""
    ? `${name}'s items as functions, for any ${name} account connected through the connect worker.`
    : trimmed,
  "description"
);
const constant = id.toUpperCase().replaceAll("-", "_");

await requireFree(id);

scaffold({
  description,
  name: id,
  renames: [
    // The template's id is its package, function prefix, folder and service id at once.
    [/\bsample-service\b/gu, id],
    [/SAMPLE_SERVICE_KEY/gu, `${constant}_KEY`],
    // The service's own name in prose; the placeholder address api.example.com stays until
    // the real one replaces it.
    [/\bSample Service\b/gu, name],
    // A copy is not the template.
    [/\n\nThis is the template `pnpm new-service` copies[^\n]*/gu, ""],
    [/\n## What this template shows\n[\s\S]*$/gu, "\n"],
  ],
  template: "sample-service",
});
console.log(`workers/${id} is ${id}, a service on connect that passes every
check as it is. It still points at a placeholder API. To make it ${name}, change:
  src/service.ts          base_url, how it signs in (api_key, oauth2, or a suite), identity
  src/contracts.ts        the functions: ids ${id}::<things>::<verb>, typed input and output;
                          named (its id and name), failures from connect/service-contract.
                          ${id}::orders::place is an example: replace it with the service's own
                          spending or sending function (one that keeps person-approval), or delete it.
                          A function that changes nothing is readOnly: true; every other says in
                          whose name with onBehalf ("nobody_else" when it changes only the
                          person's own things or the worker's own state, and nothing they cannot
                          get back, or something shared in a way that can be taken back, costs
                          nothing, reaches nobody and shows nobody anything new; "sends" when it
                          cannot tell whom it reaches; "deletes_for_good" when the person cannot
                          get back what it takes, or it cannot tell)
  src/functions.ts        their handlers, one connect request each
  ui/                     its page in iii's console: ui/src/state.ts (atoms over the contracts),
                          ui/src/page.tsx (Dashboard Blocks from console-blocks, in iii's
                          frame), ui/page.tsx (its header, shown while the rest loads: keep
                          title and description as the page has them; the service's logo comes
                          with the page); with no page, delete ui/, the consolePage line in
                          src/index.ts and the ui-content permission
  tests/                  the handlers against a stand-in for connect
  iii.worker.yaml         description and tags (the description also in src/index.ts)
  README.md, skills/SKILL.md, iii-permissions.yaml
connect's README, "Adding a service", explains every field of src/service.ts.
Before building, read the layer map in docs/iii-way.md: if a stock iii worker does this job
(email, slack, github, database, browser, ...), use it or plug in behind it instead.
pnpm fix formats and fixes what it can; pnpm check, check:public, check:worker, typecheck and test
must pass. Each check:worker failure names its fix; docs/check-worker.md lists every rule.`);
