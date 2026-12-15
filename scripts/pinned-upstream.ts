// Third-party code copied unchanged, which a test holds byte for byte to its source: ui-sdk's
// files to a public commit's blobs (packages/ui-sdk-effect/tests/pin.test.ts), and what the
// shadcn CLI writes from the free Dashboard Blocks and shadcn items, and the registry items it
// writes them from (packages/console-blocks/regenerate/tests/generated.test.ts). The checks that
// judge how we write pass over what their authors wrote, and nothing more. A file listed here by
// its path, whose bytes hash to the SHA-256 recorded for it, is theirs: `pnpm check:public` reads
// it with every rule but the ones named for it, and `pnpm lint:counts --since` does not count the
// `oxlint-disable` comments in it, given with their authors' reasons. A file with any other bytes
// or at any other path is ours, read with every rule. Only the files a check would otherwise stop
// on are listed; after an update, a test names the file whose bytes no longer match, and its new
// digest.
import { createHash } from "node:crypto";

/** What a pinned file may hold: the check:public rules (by their reason) it is not read with. */
export interface Pin {
  readonly publicRules: readonly string[];
  readonly sha256: string;
}

/**
 * The pinned files a check would stop on: the blocks' made-up addresses (in the registry items
 * they are written from too), ui-sdk's objects' `internal` properties, which read as local network
 * names, its comments about one change built on another, which read as a plan, and the blocks'
 * own `oxlint-disable` comments.
 */
export const PINNED = {
  "packages/console-blocks/registry-source/dashboardblocks/base/forms-01.json":
    {
      publicRules: ["email address"],
      sha256:
        "30376651cfff45a28207b750f18426d173234b3c09273c76da93b029cdfdeac9",
    },
  "packages/console-blocks/registry-source/dashboardblocks/base/forms-02.json":
    {
      publicRules: ["email address"],
      sha256:
        "015145f6c98880059b777548bfa13be3ba2535cf1e8718d65b1b402d8117cc62",
    },
  "packages/console-blocks/src/generated/dashboardblocks/forms.tsx": {
    publicRules: [],
    sha256: "014e8658d11d0705bc0be45d966c3da97af22b53cdcf5dea04f038c12e0d23b6",
  },
  "packages/console-blocks/src/generated/dashboardblocks/forms/forms-01.tsx": {
    publicRules: ["email address"],
    sha256: "1f919c5b7fd648a9ba8f751ac4c91354042a1f8d5afc0eb5a06816b657a1b49c",
  },
  "packages/console-blocks/src/generated/dashboardblocks/forms/forms-02.tsx": {
    publicRules: ["email address"],
    sha256: "50cda581f77839d7cb04f7c927f5906e6ce3d2cd87a72ebbcc8d701fddd39968",
  },
  "packages/console-blocks/src/generated/dashboardblocks/table.tsx": {
    publicRules: [],
    sha256: "ed3154dd883a68a87459ace1938286a5f15da9be5b53c070d610f009a9382f46",
  },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/autocomplete/autocomplete-api.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "fb699809ead9e0c1b6cc2907a77ea96db8fe2414affc9ad313c08a29208141fc",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/checkbox/checkbox.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "318662138058552d06d169b5475e4e0685303f06f04d4f83edee8c46775a5893",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/combobox/combobox-api.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "6c8fb18d2f9c1a867f103a406ea1ed0daefa1ac90eacc83dc1d300e2e37c7add",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/combobox/combobox-parts.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "d1504e886dc09ab51685a1805524f9f6b5106f530afc5d0cdf66f29fbd3a89e0",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/date-picker/date-picker-api.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "ecd455e71553db9e667d9c579ebfb45b3bb63789b574a9c0c1683b83d5c7ce69",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/dialog/dialog-api.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "c169ffd75eac38de6c983393e7c38517cb5512d1170de27ecdc27276c5c98aa4",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/dialog/dialog-parts.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "c43a0c28c4ba72dbfdee00d7ea382e54d94821e86cc2d6498c16939fca061de1",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/drawer/drawer-api.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "7959ce493c57590c472cd6b29c13f2f652567b9d0536f09d1472ca88511c2741",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/input/input.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "83f807d081576feb21ca4153842a043b0557ef29f6f0ae6d97e5901824855b3e",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/listbox/listbox-root-parts.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "c7b63a78e0ff1977937b214ea49650db6d8f0fedec2d72c0ee82ed7c3b16e42c",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/password-input/password-input.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "5112dfeb31c11d4fe5a4cf77f9ee48161b2b6de3cd74ab8af5bfd62ad179d2a0",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/popover/popover.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "2b85da607081b8b08cdb516c7dfea2fdebcec7eee7c998a077198fd534bb6580",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/rating/rating.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "1b4585fd98dbaefcc8a90b5c6fd9e9e18dc47689c5ddccfc4f0b0cd2e14c961e",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/resizable/resizable-api.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "e232a34cafd2e345dc856c5d3f8af175b088da3481364781c9c029476033283a",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/select/select-api.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "df147e1d6b8ef06f74bb6bb781cf31ea6c1ca3826a6f9be076ec45c99590602a",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/select/select-parts.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "45e432a3d445a9e57cc72aef3467b006aece90d0b64f6245b4401e87df60daf3",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/slider/slider-values.ts":
    {
      publicRules: ["a plan (private)"],
      sha256:
        "b3200305d4e34e3ab458940e65892fd03a4746088d654e5411ccf2d576ce1692",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/toast/toast-parts.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "3c36cb0b4545e468abb8de8b0263c78379b7aa5646acedb44c9b00afe6602099",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/components/tooltip/tooltip.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "458b6854e980e22aa1985014022b4ef1e7ede4da3f5fe76ea8bf4edd90ba9d25",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/foundation/lists/listbox-parts.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "8d6eb563561366735f0e973389673c7a8f16436bd56bc75b485ff38f52b3481b",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/foundation/lists/listbox-search.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "2e4f1b31e789f358657c2d1be038b1cd6650be5b37f878576f0e8d0d53853e2a",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/foundation/lists/listbox-select-all.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "15b3d52c8a3777c45d6a89152d3c503db86afcea033afe4fb62965e10d3a87b2",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/foundation/popups/popup-slots.ts":
    {
      publicRules: ["local network name"],
      sha256:
        "771a5fe1360624c1a7a79683f23ebba72596003a8c246b5d8a78024a0700c94d",
    },
  "packages/ui-sdk-effect/upstream/packages/core/src/foundation/popups/sheet-effects.ts":
    {
      publicRules: ["a plan (private)"],
      sha256:
        "d1e39e911401c2f96cd6796755ff6920a11215f908cd4aa73d474f7c6d7e15d3",
    },
  "packages/ui-sdk-effect/upstream/packages/effect/src/token-input.ts": {
    publicRules: ["local network name"],
    sha256: "5b33101910d3ae50901ec2ebc40df6008b44ec4ba683442d2944a5b31b00815d",
  },
} as const satisfies Readonly<Record<string, Pin>>;

const BY_PATH = new Map<string, Pin>(Object.entries(PINNED));

/** The SHA-256 of `bytes`, in hex. */
export const sha256 = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * The pin of the file at `file` (its path from the checkout's root, exactly as listed) when
 * `bytes` are the bytes recorded for it; nothing for any other path or any other bytes.
 */
export const pinOf = (file: string, bytes: Uint8Array): Pin | undefined => {
  const pin = BY_PATH.get(file);
  return pin !== undefined && sha256(bytes) === pin.sha256 ? pin : undefined;
};
