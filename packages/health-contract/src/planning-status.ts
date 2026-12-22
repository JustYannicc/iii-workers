import * as Schema from "effect/Schema";

// Only a triggering plan has a duration. Round it to whole seconds
// and cap it at the scheduled read's budget.
export const PlanningStatusView = Schema.Struct({
  expiresAt: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 8_640_000_000_000_000 })
  ),
  timing: Schema.Union([
    Schema.Literals(["clear", "size", "deadline", "unconfirmed"]),
    Schema.Int.check(Schema.isBetween({ minimum: 15, maximum: 25 })),
  ]),
  storage: Schema.Boolean,
});
export type PlanningReport = typeof PlanningStatusView.Type;
export type PlanningAdvice = Pick<PlanningReport, "timing" | "storage">;

export const planningLifetimeMs = 120_000;
export const currentPlanningStatus = (report: PlanningReport, now: number) =>
  report.expiresAt > now && report.expiresAt - now <= planningLifetimeMs;

const sizeNote =
  "At this pool size, gauges and forecasts may time out. Run the timing check in Watch's guide on this machine.";
const storageNote =
  "At this size, the pool’s history may stop fitting in Watch. Reduce accounts or quota windows.";
const remedy = "Give Watch more CPU or reduce the number of accounts.";

const timingNote = (seconds: number | "deadline" | "unconfirmed") => {
  if (seconds === "deadline") {
    return `Planning this pool hit Watch’s 25 s limit on this machine. ${remedy}`;
  }
  if (seconds === "unconfirmed") {
    return "Planning was slow on this machine. Watch needs fresh readings to confirm recovery. Check the monitor and its database.";
  }
  return `Planning this pool took ${seconds} s of Watch’s 25 s budget on this machine. Gauges and forecasts may time out. ${remedy}`;
};

export const planningText = ({ timing, storage }: PlanningAdvice) => {
  const parts = [];
  if (timing === "size") {
    parts.push(sizeNote);
  } else if (timing !== "clear") {
    parts.push(timingNote(timing));
  }
  if (storage) {
    parts.push(storageNote);
  }
  return parts.length ? parts.join(" ") : undefined;
};
