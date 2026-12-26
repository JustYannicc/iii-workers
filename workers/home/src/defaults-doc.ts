// The README's list of what needs a person by default, written from the settings' own defaults,
// so the two cannot differ: `node scripts/defaults.ts` writes it, and a test fails when the README
// holds anything else.
import { Schema } from "effect";

import type { Allowed } from "./everyday.ts";
import { withFloor } from "./floor.ts";
import { settings } from "./settings.ts";

export const START = "<!-- defaults: written by node scripts/defaults.ts -->";
export const END = "<!-- /defaults -->";

const code = (text: string) => `\`${text}\``;

const list = (patterns: readonly string[]) => patterns.map(code).join(", ");

const allowedText = (allowed: Allowed): string => {
  switch (allowed.kind) {
    case "range": {
      return `${allowed.min}–${allowed.max}`;
    }
    case "oneOf": {
      return allowed.values.map(String).join(" | ");
    }
    case "numbers": {
      return `up to ${allowed.most} numbers ${allowed.min}–${allowed.max}`;
    }
    case "setpoint": {
      return `a ${allowed.of === "heating" ? "heating" : "hot-water"} setpoint on an exempt device`;
    }
    case "media": {
      return allowed.patterns.join(" | ");
    }
    case "flag":
    case "targets":
    case "text":
    case "texts": {
      return allowed.kind;
    }
    default: {
      return "";
    }
  }
};

/** The defaults section, as the README holds it between START and END. */
export const defaultsMarkdown = () => {
  const sensitive = withFloor(
    Schema.decodeUnknownSync(settings.schema)({}).sensitive
  );
  const everyday = sensitive.everyday.map(({ action, data }) => {
    const keys = Object.entries(data).map(
      ([key, allowed]) => `${key} (${allowedText(allowed)})`
    );
    return `  - ${code(action)}${keys.length === 0 ? ", no data" : `: ${keys.join(", ")}`}`;
  });
  return [
    START,
    "",
    `- **These may change without asking** (\`sensitive.withoutAsking\`): ${sensitive.withoutAsking.length === 0 ? "none" : list(sensitive.withoutAsking)}.`,
    "- **Everyday actions** (`sensitive.everyday`) and the data they accept. Changes still require an exception for every entity and must pass all other checks.",
    ...everyday,
    `- **Actions that always need a person** (the floor in \`src/floor.ts\`, plus \`sensitive.actions\`): ${list(sensitive.actions)}.`,
    `- **Entities any action on which needs a person** (the floor, plus \`sensitive.entities\`), by entity id, friendly name or device name, case and accents aside: ${list(sensitive.entities)}.`,
    `- **Device classes** (the floor, plus \`sensitive.deviceClasses\`): ${list(sensitive.deviceClasses)}.`,
    `- **When nobody is home or people are withheld** (\`sensitive.away\`): ${list(sensitive.away)}.`,
    `- **Setpoint limits for exceptions** (\`sensitive.setpoint\`, °C, read in each entity's unit): heating ${sensitive.setpoint.heating.min}–${sensitive.setpoint.heating.max}, hot water ${sensitive.setpoint.hotWater.min}–${sensitive.setpoint.hotWater.max}.`,
    `- **Trusted scripts and automations** (\`sensitive.trusted\`): ${sensitive.trusted.length === 0 ? "none" : list(sensitive.trusted)}.`,
    "",
    END,
  ].join("\n");
};
