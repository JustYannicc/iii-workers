// What the worker offers: the function iii's browser worker calls before each launch of its shared
// Chromium when its `chromium_provider` names this worker, a status, and which version a build is.
//
// `launch` is the browser's provider contract, as it calls `<worker>::browser::launch`: a failure is
// a reply, `{ error: { code, message } }`, and the browser passes on only the codes not_configured,
// unsupported_platform, unavailable and refused. Only while the engine does not say who calls is it a
// failed call (`caller_unanswered`); the browser launches its own Chromium then too. The reply carries the
// licence key twice (the download's header and the launch's environment), so it answers the
// browser worker alone and nobody may observe it.
import { programVersion } from "connect/browser-program";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

/** A failure, as the browser reads it from the reply. */
export const ErrorReply = Schema.Struct({
  error: Schema.Struct({
    code: Schema.Literals([
      "not_configured",
      "unsupported_platform",
      "unavailable",
      "refused",
    ]).annotate({
      description:
        "not_configured (no licence key, or one that is not a CloakBrowser key), unsupported_platform, unavailable (no build could be checked, or the engine, state or secrets did not answer in time), or refused (only the browser worker is answered).",
    }),
    message: Schema.String.annotate({
      description: "What went wrong, in words. Never the key.",
    }),
  }),
});

/** The build the browser downloads, checks against `sha256` and keeps in its own cache. */
const Build = Schema.Struct({
  id: Schema.String.annotate({
    description:
      "cloakbrowser-<version>-<platform>-<first 12 of sha256>: the build's folder in the browser's cache.",
  }),
  url: Schema.String.annotate({
    description: "CloakHQ's download address of that version.",
  }),
  headers: Schema.Record(Schema.String, Schema.String).annotate({
    description:
      "Sent with the download only: the licence key as a bearer token, and the platform.",
  }),
  sha256: Schema.String.annotate({
    description:
      "The archive's SHA-256, as CloakHQ's Ed25519-signed SHA256SUMS of that version names it.",
  }),
  format: Schema.Literal("tar.gz"),
  executable: Schema.Literal("chrome"),
});

export const LaunchReply = Schema.Struct({
  build: Build,
  args: Schema.Struct({
    add: Schema.Array(Schema.String).annotate({
      description:
        "The installation's fixed device seed and the platform it presents: --fingerprint=<seed> --fingerprint-platform=<platform>.",
    }),
    drop: Schema.Array(Schema.String).annotate({
      description: "enable-automation: CloakBrowser runs without it.",
    }),
  }),
  env: Schema.Struct({
    CLOAKBROWSER_LICENSE_KEY: Schema.String.annotate({
      description:
        "The licence key, which CloakBrowser checks with CloakHQ at every launch.",
    }),
  }),
});

export const launch = defineFunction({
  callerBound: true,
  description:
    "The browser worker's Chromium provider: names the latest CloakBrowser build whose archive hash CloakHQ's signed manifest vouches for, with the licence key for its download and launch, the installation's device seed, and enable-automation left out. Answers only the browser worker.",
  id: "cloakbrowser::browser::launch",
  // Not in the engine's default listings: only the browser worker calls it.
  internal: true,
  // Nobody may observe it: an observer would receive the key.
  observable: false,
  // It makes the device seed once and keeps the builds it checked: the worker's own state.
  onBehalf: "nobody_else",
  returnsCredential:
    "the browser worker, which sends it only with CloakHQ's download and sets it only in CloakBrowser's environment; never an agent, and this function answers no caller but browser",
  input: Schema.Struct({
    os: Schema.String.annotate({
      description:
        "The browser's operating system, as Rust names it: linux, macos, windows.",
    }),
    arch: Schema.String.annotate({
      description: "Its processor, as Rust names it: x86_64, aarch64.",
    }),
    headless: Schema.Boolean.annotate({
      description: "Whether the browser launches headless.",
    }),
  }),
  output: Schema.Union([LaunchReply, ErrorReply]),
});

/** Where the worker stands, as a fixed code. */
export const StatusReason = Schema.Literals([
  "ok",
  "key_missing",
  "key_malformed",
  "key_unreadable",
  "unreachable",
  "signature_invalid",
  "version_mismatch",
  "archive_missing",
  "version_rollback",
  "state_unavailable",
  "seed_differs",
]);

const Verified = Schema.Struct({
  version: Schema.String,
  sha256: Schema.String.annotate({
    description: "The archive's SHA-256 the signed manifest names.",
  }),
  verified_at: Schema.String.annotate({
    description: "When its manifest was checked, as an ISO 8601 instant.",
  }),
});

export const status = defineFunction({
  title: "Check whether CloakBrowser can be used",
  description:
    "Whether the worker can supply CloakBrowser: a licence key is readable and shaped like one, a device seed exists, and the build it would name, with when its signed manifest was checked. Never the key.",
  id: "cloakbrowser::status",
  readOnly: true,
  input: Schema.Struct({
    fresh: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Ask CloakHQ for its latest build and check its signed manifest now, past the interval in the settings: at most once a minute, a fresh call within it getting the last answer. Reported only: the first launch after the interval keeps what CloakHQ offers then. Defaults to false.",
      })
    ),
  }),
  output: Schema.Struct({
    platform: Schema.String.annotate({
      description:
        "The CloakHQ platform reported on: the one the browser last asked for, else linux-x64.",
    }),
    reason: StatusReason.annotate({
      description:
        "ok, or the first thing in the way: key_missing, key_malformed, key_unreadable, unreachable (CloakHQ did not answer), signature_invalid, version_mismatch, archive_missing (CloakHQ's manifest was refused), version_rollback (CloakHQ named a version older than the one accepted before), state_unavailable (the worker's records could not be read), seed_differs (the device seed kept is not the one the machine had before: no build is handed out until they are the same).",
    }),
    key: Schema.Boolean.annotate({
      description:
        "A licence key is readable and shaped like a CloakBrowser key.",
    }),
    seed: Schema.Boolean.annotate({
      description: "The installation's device seed exists.",
    }),
    current: Schema.optionalKey(
      Verified.annotate({ description: "The build the browser is handed." })
    ),
    found: Schema.optionalKey(
      Verified.annotate({
        description:
          "The build a check in the last minute accepted, when the browser is not handed it: the first launch after the interval takes what CloakHQ offers then.",
      })
    ),
    held_back: Schema.optionalKey(
      Verified.annotate({
        description:
          "A newer build that did not start, so the browser is handed the one before. It is tried again a day later, or another once CloakHQ offers one.",
      })
    ),
    previous: Schema.optionalKey(
      Verified.annotate({ description: "The build handed before it." })
    ),
    checked_at: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "When CloakHQ was last asked for its latest build (by a launch, or a status call or the hourly look in the last minute), as an ISO 8601 instant.",
      })
    ),
  }),
});

/** Which version a build is, and the newer one that is out: for the account's row on Connections. */
export const buildVersion = programVersion("cloakbrowser");
