// Which files `pnpm check:public` reads, without reading any: kept apart from the check so a test
// can ask it without running the check.

// The lockfile holds registry URLs and hashes only.
const skipped = new Set(["pnpm-lock.yaml"]);

// Third-party code copied unchanged from a public commit, which a test holds byte for byte to
// that commit's blobs (packages/ui-sdk-effect/tests/pin.test.ts): nothing of ours can be in it,
// and its code trips the rules (an object's property named `internal` reads as a local network
// name).
const pinnedUpstream = ["packages/ui-sdk-effect/upstream/"];

/** A file the check reads, by its path from the checkout's root: anything but those. */
export const checked = (file: string): boolean =>
  file !== "" &&
  !skipped.has(file) &&
  !pinnedUpstream.some((folder) => file.startsWith(folder));
