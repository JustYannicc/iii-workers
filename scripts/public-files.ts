// Which files `pnpm check:public` reads, without reading any: kept apart from the check so a test
// can ask it without running the check.

// The lockfile holds registry URLs and hashes only.
const skipped = new Set(["pnpm-lock.yaml"]);

// Third-party code copied unchanged: nothing of ours can be in it, and its code trips the rules.
// ui-sdk's files, which a test holds byte for byte to a public commit's blobs
// (packages/ui-sdk-effect/tests/pin.test.ts), where an object's property named `internal` reads as
// a local network name; and the free Dashboard Blocks registry items, which a test holds byte for
// byte to a commit of the registry's public repository (packages/console-blocks/regenerate/tests/
// pin.test.ts), with what the pinned shadcn CLI writes from them, which a test holds byte for byte
// to the CLI's output (…/generated.test.ts), whose example data holds made-up email addresses.
const pinnedUpstream = [
  "packages/ui-sdk-effect/upstream/",
  "packages/console-blocks/registry-source/dashboardblocks/",
  "packages/console-blocks/src/generated/",
];

/** A file the check reads, by its path from the checkout's root: anything but those. */
export const checked = (file: string): boolean =>
  file !== "" &&
  !skipped.has(file) &&
  !pinnedUpstream.some((folder) => file.startsWith(folder));
