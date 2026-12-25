import { writeSignalFile } from "./signal-file.ts";

interface Snapshot {
  readonly sequence: number;
}

// At most one write in flight. A change during a write gets one more pass.
// A failed write by itself waits for the next heartbeat.
export const signalPublisher = (
  file: string | undefined,
  snapshot: () =>
    | {
        writer?: Snapshot;
        availability?: string;
        secretStore?: string;
        outside?: string;
        usageCheck?: string;
      }
    | undefined,
  sequence: () => number,
  advanceSequence: () => void
) => {
  let dirty = true;
  let closing = false;
  let active: Promise<void> | undefined;
  let scheduled: NodeJS.Immediate | undefined;
  const controller = new AbortController();
  const { signal } = controller;

  const publish = async () => {
    if (file === undefined || signal.aborted || !dirty) {
      return;
    }
    try {
      const current = snapshot();
      if (current === undefined) {
        return;
      }
      const { writer } = current;
      const written =
        writer !== undefined &&
        (await writeSignalFile(file, JSON.stringify(writer), signal));
      // The legacy reader accepts only its exact schema. An incomplete
      // pair is unknown to the new reader and harmless to the old one.
      if (written && current.availability !== undefined && !signal.aborted) {
        await writeSignalFile(
          `${file}.availability`,
          current.availability,
          signal
        );
      }
      if (written && current.secretStore !== undefined && !signal.aborted) {
        await writeSignalFile(
          `${file}.secret-store`,
          current.secretStore,
          signal
        );
      }
      if (current.outside !== undefined && !signal.aborted) {
        await writeSignalFile(`${file}.outside`, current.outside, signal);
      }
      if (written && current.usageCheck !== undefined && !signal.aborted) {
        await writeSignalFile(
          `${file}.usage-shape`,
          current.usageCheck,
          signal
        );
      }
      dirty = !written || sequence() !== writer.sequence;
    } catch {
      // The last complete snapshot ages out if publication keeps failing.
      dirty = true;
    }
  };

  const queue = () => {
    if (file === undefined || closing || scheduled || active) {
      return;
    }
    scheduled = setImmediate(() => {
      scheduled = undefined;
      const attempted = sequence();
      active = publish().finally(() => {
        active = undefined;
        if (sequence() !== attempted) {
          queue();
        }
      });
    });
    scheduled.unref();
  };

  const heartbeat =
    file === undefined
      ? undefined
      : setInterval(() => {
          advanceSequence();
          dirty = true;
          queue();
        }, 5000);
  heartbeat?.unref();
  queue();

  const flush = async () => {
    await active;
    const attempted = sequence();
    await publish();
    // TERM or INT may arrive during the final fault write.
    if (sequence() !== attempted) {
      await publish();
    }
  };

  return {
    dirty() {
      dirty = true;
      queue();
    },
    async close() {
      closing = true;
      clearInterval(heartbeat);
      clearImmediate(scheduled);
      if (file === undefined) {
        return;
      }
      const timeout = Promise.withResolvers<undefined>();
      const timer = setTimeout(() => {
        controller.abort();
        timeout.resolve(undefined);
      }, 200);
      try {
        await Promise.race([flush(), timeout.promise]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
};
