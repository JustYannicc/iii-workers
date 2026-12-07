// Start a worker from the template: copy workers/hello to workers/<name> and rename it, so the
// copy passes every check and packs as signalbox-<name> with functions <name>::<verb>.
//   pnpm new-worker inbox ["What it does, in one sentence."]
// A worker for an outside service's API is `pnpm new-service` instead.
import { isName, oneLine, scaffold, stop } from "./scaffold.ts";

const [givenName, given] = process.argv.slice(2);
const name = isName(givenName)
  ? givenName
  : stop(
      'usage: pnpm new-worker <name> ["description"]   (name: lowercase letters, digits and dashes)'
    );
// Until it is rewritten the copy greets, so the default description says so truthfully.
const trimmed = given?.trim() ?? "";
const description = oneLine(
  trimmed === ""
    ? `Greets a name; the starting point of signalbox-${name}.`
    : trimmed,
  "description"
);

scaffold({
  description,
  name,
  // Every place the template states its name: package, functions, paths, settings entry,
  // manifest and worker layer.
  renames: [
    [/signalbox-hello/gu, `signalbox-${name}`],
    [/\bhello::/gu, `${name}::`],
    [/workers\/hello\b/gu, `workers/${name}`],
  ],
  template: "hello",
});
console.log(`workers/${name} is signalbox-${name}, a renamed copy of the greeting template that
passes every check as it is. To make it yours, change:
  src/contracts.ts        the functions: ids ${name}::<verb>, typed input, output, failures
  src/greet.ts            their handlers (rename the file to what it does)
  src/settings.ts         what a person may tune, each with a default and a description
  src/index.ts            the functions served, and the worker's description
  tests/                  tests of the new handlers on testLayer
  iii.worker.yaml         description and tags (the description also in src/index.ts)
  README.md               the registry page: functions, settings, failures, permissions
  skills/SKILL.md         when an agent should use it (read iii's skill-doc rules first)
  iii-permissions.yaml    which functions agents may call without approval
pnpm pack-worker ${name} fails while README.md or SKILL.md document a function the contracts lack.`);
