// `iii-effect/refusing-mark`: how person-approval's `refusing` marks the handler it builds, so
// `implement` takes it for a contract that says `refuses`. Only person-approval imports this entry:
// `pnpm check:worker` fails a worker that imports it or names `markRefusing`, and
// `pnpm check:imports` fails any other package's source that imports it. It stops a mistake, not
// code that means to get past it.
export { markRefusing } from "./refusing-mark.ts";
