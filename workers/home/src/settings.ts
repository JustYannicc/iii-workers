// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema; every field has a default.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { EVERYDAY, Everyday } from "./everyday.ts";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const Patterns = (title: string, description: string) =>
  Schema.Array(Schema.String).annotate({ title, description });

const temperatures = (title: string) =>
  Schema.Struct({
    min: Schema.Finite.annotate({
      title: "Minimum (°C)",
      description: "Ask before setting a temperature below this value.",
    }),
    max: Schema.Finite.annotate({
      title: "Maximum (°C)",
      description: "Ask before setting a temperature above this value.",
    }),
  }).annotate({
    title,
    description:
      "Choose the range that can be set without asking when all other checks pass.",
  });

export const Sensitive = Schema.Struct({
  everyday: withDefault(
    Schema.Array(Everyday).annotate({
      title: "Everyday actions",
      description:
        "Only listed actions with allowed inputs can run without asking, and the other approval rules still apply.",
    }),
    EVERYDAY
  ),
  trusted: withDefault(
    Patterns(
      "Trusted devices and automations",
      "List the entities you trust to run without asking, using * for any text or an area ID for switches and remotes, subject to built-in restrictions."
    ),
    []
  ),
  actions: withDefault(
    Patterns(
      "Always ask for these actions",
      "Require approval for matching actions in addition to the built-in checks, using * for any text."
    ),
    []
  ),
  away: withDefault(
    Patterns(
      "Approval when away or presence is hidden",
      "Require approval when nobody is home. While the person category is hidden, always ask for these actions so the answer cannot reveal who is home."
    ),
    [
      "vacuum.start",
      "vacuum.start_pause",
      "vacuum.clean_*",
      "vacuum.send_command",
      "lawn_mower.start_mowing",
    ]
  ),
  entities: withDefault(
    Patterns(
      "Always ask for these entities",
      "Require approval for every action on a matching entity, using * for any text."
    ),
    []
  ),
  setpoint: withDefault(
    Schema.Struct({
      heating: temperatures("Heating"),
      hotWater: temperatures("Hot water"),
    }).annotate({
      title: "Temperature ranges",
      description:
        "Ask for approval if the device reports no temperature unit or the requested temperature falls outside the range after conversion.",
    }),
    { heating: { max: 30, min: 5 }, hotWater: { max: 60, min: 40 } }
  ),
  deviceClasses: withDefault(
    Patterns(
      "Always ask for these device types",
      "Require approval for devices matching a type such as cover.garage, using * for any text."
    ),
    []
  ),
});

export const Appliances = Schema.Struct({
  finish: withDefault(
    Patterns(
      "Program end time",
      "Match the names or IDs of sensors that report when a program will finish."
    ),
    ["*finish*", "*end_time*", "*programme_end*", "*program_end*"]
  ),
  phase: withDefault(
    Patterns(
      "Program stage",
      "Match the names that identify the current stage of an appliance program."
    ),
    ["*phase*", "*step*"]
  ),
  program: withDefault(
    Patterns(
      "Program name",
      "Match the names that identify which program is running."
    ),
    ["*program*", "*programme*"]
  ),
  remaining: withDefault(
    Patterns(
      "Time remaining",
      "Match the names of sensors that report how long a program has left."
    ),
    ["*remaining*", "*time_left*"]
  ),
  status: withDefault(
    Patterns(
      "Appliance status",
      "Match the names that report the current state of an appliance."
    ),
    ["*status*", "*operation_state*", "*state*"]
  ),
});

export const settings = defineSettings({
  description:
    "Choose when to ask before controlling devices and which changes to report.",
  sections: [
    { title: "Approval", fields: ["quoteMinutes", "sensitive"] },
    {
      title: "Changes and appliances",
      fields: ["attributeChanges", "ignore", "appliances"],
    },
    { title: "History and images", fields: ["historyHours", "pictures"] },
    { title: "Media", fields: ["media"] },
    { title: "Limits and timeouts", fields: ["readLimit", "timeoutSeconds"] },
    { title: "Privacy", fields: ["withheld"] },
  ],
  operator: [
    {
      env: "HOME_BACKENDS",
      title: "Connected home services",
      description:
        "The server chooses which services can receive device requests, and no devices are available without one.",
    },
    {
      env: "HOME_PICTURES_BUCKET",
      title: "Custom image storage",
      description:
        "The server chooses where to store pictures from your devices.",
    },
  ],
  schema: Schema.Struct({
    appliances: withDefault(
      Appliances.annotate({
        title: "Appliance sensors",
        description:
          "Choose how to recognize appliance programs and their progress from sensor names.",
      }),
      {}
    ),
    attributeChanges: withDefault(
      Patterns(
        "Detailed changes",
        "Report changes such as brightness or track name for these device types even when their main state stays the same."
      ),
      [
        "light",
        "climate",
        "cover",
        "fan",
        "media_player",
        "vacuum",
        "water_heater",
        "humidifier",
      ]
    ),
    quoteMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 1 })
      ).annotate({
        title: "Approval time limit (minutes)",
        description:
          "An action request expires if you do not approve it within this time.",
      }),
      15
    ),
    pictures: withDefault(
      Schema.Struct({
        maxBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
          title: "Maximum image size (bytes)",
          description: "Reject images larger than this limit.",
        }),
        minutes: Schema.Int.check(
          Schema.isBetween({ maximum: 60, minimum: 1 })
        ).annotate({
          title: "Image lifetime (minutes)",
          description:
            "Limit how long an image link works and when stored pictures are due for removal.",
        }),
      }).annotate({
        title: "Images",
        description:
          "Choose how large a picture may be and how long it stays available.",
      }),
      { maxBytes: 10 * 1024 * 1024, minutes: 10 }
    ),
    media: withDefault(
      Schema.Struct({
        storedLinkMinutes: Schema.Int.check(
          Schema.isBetween({ maximum: 1440, minimum: 5 })
        ).annotate({
          title: "Stored file link lifetime (minutes)",
          description:
            "How long the signed link to a stored file works once it is played. A player may fetch parts of the file for as long as it plays, so keep it longer than the longest file.",
        }),
      }).annotate({
        title: "Media",
        description: "How stored files are played on media players.",
      }),
      { storedLinkMinutes: 180 }
    ),
    historyHours: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 8760, minimum: 1 })
      ).annotate({
        title: "Default history (hours)",
        description:
          "Choose how far back to look when a history request omits the time range.",
      }),
      24
    ),
    ignore: withDefault(
      Patterns(
        "Ignore changes",
        "Skip change notifications for matching entities, using * for any text."
      ),
      ["sun.*", "update.*", "sensor.*_last_seen", "sensor.*_rssi"]
    ),
    sensitive: withDefault(
      Sensitive.annotate({
        title: "Actions that need approval",
        description:
          "Choose when to ask before acting, while keeping the built-in safety checks in force.",
      }),
      {}
    ),
    readLimit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 500_000, minimum: 100 })
      ).annotate({
        title: "Maximum records per source",
        description:
          "Report a problem for a source that returns more states, devices, areas or actions than this in a list.",
      }),
      20_000
    ),
    timeoutSeconds: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 120, minimum: 1 })).annotate(
        {
          title: "Source timeout (seconds)",
          description:
            "Stop waiting for a connected home service after this long.",
        }
      ),
      10
    ),
    withheld: withDefault(
      Patterns(
        "Who is home stays private",
        "Hide states, history and change events for these kinds from every caller. With the person category on the list, starting a vacuum needs approval by default even when someone is home. Clear the list to show all kinds."
      ),
      ["person", "device_tracker"]
    ),
  }),
});

export type Settings = typeof settings.schema.Type;
