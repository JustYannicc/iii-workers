import type {
  MissedReason,
  WriterCondition,
  WriterFault,
  WriterRecorder,
} from "../src/team/writer-signals.ts";

export const collectSignals = () => {
  const events: WriterCondition[] = [];
  const generations: number[] = [];
  const faults: WriterFault[] = [];
  const missed: MissedReason[] = [];
  const signals: WriterRecorder = {
    generation: (value) => {
      generations.push(value);
    },
    missed: (reason) => {
      missed.push(reason);
    },
    record: (code) => {
      events.push(code);
    },
    fault: (code) => {
      if (faults.length) {
        return false;
      }
      faults.push(code);
      return true;
    },
  };
  return { signals, events, generations, faults, missed };
};
