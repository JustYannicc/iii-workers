// The shared mark of each lab with one. OpenAI's stands for Codex and Grok's for xAI.
import type { Icon } from "service-logos";
import { iconClaude, iconGrok, iconOpenai } from "service-logos/icons";

export const labLogos: ReadonlyMap<string, Icon> = new Map<string, Icon>([
  ["claude", iconClaude],
  ["codex", iconOpenai],
  ["xai", iconGrok],
]);
