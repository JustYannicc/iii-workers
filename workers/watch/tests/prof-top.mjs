// The functions with the most time of their own in a CPU profile.
import { readFileSync, readdirSync } from "node:fs";
const file = readdirSync(".").find((f) => f.endsWith(".cpuprofile")), p = JSON.parse(readFileSync(file, "utf8")), own = new Map(), name = new Map(p.nodes.map((n) => [n.id, `${n.callFrame.functionName || "(anonymous)"} ${n.callFrame.url.split("/").at(-1)}:${n.callFrame.lineNumber + 1}`]));
p.samples.forEach((id, i) => own.set(name.get(id), (own.get(name.get(id)) ?? 0) + p.timeDeltas[i]));
for (const [f, t] of [...own].sort((a, b) => b[1] - a[1]).slice(0, 28)) console.log(`TOP ${(t / 1e6).toFixed(2).padStart(6)} s ${f}`);
