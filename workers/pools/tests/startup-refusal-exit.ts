import { installStartupExit } from "../src/startup-refusal.ts";

const [status, reported] = process.argv.slice(2).map(Number);
const refusal = installStartupExit(() => false);
const groups = [70, 71, 72, 73, 74, 75, 76, 77, 78] as const;
const group = groups.find((code) => code === reported);
if (group !== undefined) {
  refusal.report(group);
}
process.exit(status);
