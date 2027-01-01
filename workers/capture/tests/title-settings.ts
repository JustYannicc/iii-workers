import { settings } from "../src/settings.ts";

/** Only the title switches vary in these tests. */
export const titleSettings = ({
  generateTitles = true,
  titleOlderNotes = false,
} = {}) =>
  settings.of({
    cleanupInstructions: "",
    cleanupModel: "",
    maxStoredMib: 65_536,
    generateTitles,
    titleOlderNotes,
    transcribeNewRecordings: false,
  });
