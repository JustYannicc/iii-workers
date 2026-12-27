// What a person sets in iii while the worker runs. The licence key itself is not a setting: the
// setting names the secret that holds it, which the Connections page writes.
import { Effect, Schema } from "effect";
import { defineSettings, SecretRef } from "iii-effect";

export const settings = defineSettings({
  description:
    "Choose how the browser's CloakBrowser is checked and presented.",
  operator: [
    {
      env: "CLOAKBROWSER_VERSION",
      title: "Pinned version",
      description:
        "The server can keep CloakBrowser on one version; otherwise it follows CloakHQ's latest build.",
    },
    {
      env: "CLOAKBROWSER_ORIGIN",
      title: "Build mirror",
      description:
        "The server can fetch builds from a mirror of cloakbrowser.dev instead of CloakHQ.",
    },
    {
      env: "CLOAKBROWSER_SIGNING_KEY",
      title: "Mirror's signing key",
      description:
        "The server can accept manifests signed by its mirror's key instead of CloakHQ's.",
    },
    {
      env: "CLOAKBROWSER_BROWSER_WORKER",
      title: "Browser worker",
      description:
        "The server can name the browser worker the key is handed to, when it runs under another name.",
    },
    {
      env: "CLOAKBROWSER_SEED_FILE",
      title: "Device seed",
      description:
        "The server can keep the device CloakBrowser presented before this worker ran it.",
    },
  ],
  schema: Schema.Struct({
    license_key: SecretRef.annotate({
      title: "Licence key",
      description:
        "The secret holding your CloakBrowser licence key, filled in when you paste the key on the Connections page.",
    }).pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed("secret://CLOAKBROWSER_LICENSE_KEY")
      )
    ),
    check_every_minutes: Schema.Int.check(
      Schema.isBetween({ minimum: 5, maximum: 10_080 })
    )
      .annotate({
        title: "Check interval (minutes)",
        description:
          "How often to check CloakHQ for a newer build for the browser to use.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    fingerprint_platform: Schema.Literals(["windows", "macos", "linux"])
      .annotate({
        title: "Presented platform",
        description:
          "The operating system CloakBrowser presents to sites, whatever it runs on.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("windows" as const))),
  }),
});

export type Settings = typeof settings.schema.Type;
