// Start a worker for an outside service's API on signalbox-connect: copy workers/example to
// workers/<id> and rename it, so the copy passes every check, registers the service with connect
// and offers <id>::items::list against a placeholder address until it is pointed at the real API.
//   pnpm new-service notion Notion ["What it does, in one sentence."]
import { isName, oneLine, scaffold, stop } from "./scaffold.ts";

const [givenId, givenName, givenDescription] = process.argv.slice(2);
const usage =
  'usage: pnpm new-service <id> <Name> ["description"]   (id: lowercase letters, digits and dashes, as in notion; Name: what people call it, as in Notion)';
const name = givenName?.trim() ?? "";
const id = isName(givenId) && name !== "" ? givenId : stop(usage);
oneLine(name, "name");
const trimmed = givenDescription?.trim() ?? "";
const description = oneLine(
  trimmed === ""
    ? `${name}'s items as functions, for any ${name} account connected through signalbox-connect.`
    : trimmed,
  "description"
);
const constant = id.toUpperCase().replaceAll("-", "_");

scaffold({
  description,
  name: id,
  renames: [
    [/signalbox-example/gu, `signalbox-${id}`],
    [/\bexample::/gu, `${id}::`],
    [/workers\/example\b/gu, `workers/${id}`],
    [/id: "example"/gu, `id: "${id}"`],
    [/service: "example"/gu, `service: "${id}"`],
    [/"service":"example"/gu, `"service":"${id}"`],
    [/EXAMPLE_KEY/gu, `${constant}_KEY`],
    // The service's own name in prose; the placeholder address api.example.com stays until
    // the real one replaces it.
    [/\bExample\b/gu, name],
    // A copy is not the template.
    [/\n\nThis is the template `pnpm new-service` copies[^\n]*/gu, ""],
  ],
  template: "example",
});
console.log(`workers/${id} is signalbox-${id}, a service on signalbox-connect that passes every
check as it is. It still points at a placeholder API. To make it ${name}, change:
  src/service.ts          base_url, how it signs in (api_key, oauth2, or a suite), identity
  src/contracts.ts        the functions: ids ${id}::<things>::<verb>, typed input and output
  src/functions.ts        their handlers, one connect request each
  tests/                  the handlers against a stand-in for connect
  iii.worker.yaml         description and tags (the description also in src/index.ts)
  README.md, skills/SKILL.md, iii-permissions.yaml
connect's README, "Adding a service", explains every field of src/service.ts.
pnpm fix formats and fixes what it can; pnpm check, check:public, typecheck and test must pass.
pnpm pack-worker ${id} fails while README.md or SKILL.md document a function the contracts lack.`);
