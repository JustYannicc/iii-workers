import { settings } from "../src/settings.ts";

/** Capture's settings with `titleModel` chosen and everything else off. */
export const titleSettings = (titleModel: string, titleOlderNotes = true) =>
  settings.of({
    cleanupInstructions: "",
    cleanupModel: "",
    maxStoredMib: 65_536,
    titleModel,
    titleOlderNotes,
    transcribeNewRecordings: false,
  });
