import { Schema } from "effect";
import { defineSettings } from "iii-effect";

// The settings panel shows the same read-only report as the page.
export const settings = defineSettings({
  description: "Package update status. The deployment owns the release policy.",
  form: new URL("../ui/dist/settings.js", import.meta.url),
  schema: Schema.Struct({}),
});
