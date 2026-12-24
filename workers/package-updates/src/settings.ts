import { Schema } from "effect";
import { defineSettings } from "iii-effect";

// The settings panel shows the same read-only report as the page.
export const settings = defineSettings({
  description:
    "Which package updates are waiting, with the rules for releases set on the server.",
  form: new URL("../ui/dist/settings.js", import.meta.url),
  schema: Schema.Struct({}),
});
