import { setTimeout as delay } from "node:timers/promises";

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
        missed?: string;
        outside?: string;
        usageCheck?: string;
        renewals?: string;
        leftOut?: string;
        accountsOut?: string;
        usagePages?: string;
        answers?: string;
        ownRefusals?: string;
      }
    | undefined,
  sequence: () => number,
  advanceSequence: () => void,
  behind: () => number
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
      const put = async (suffix: string, text: string | false | undefined) => {
        if (text !== undefined && text !== false && !signal.aborted) {
          await writeSignalFile(`${file}.${suffix}`, text, signal);
        }
      };
      await put("availability", written && current.availability);
      await put("secret-store", written && current.secretStore);
      await put("missed", written && current.missed);
      await put("own-refusals", written && current.ownRefusals);
      await put("outside", current.outside);
      await put("usage-shape", written && current.usageCheck);
      await put("renewals", written && current.renewals);
      await put("left-out", written && current.leftOut);
      await put("accounts-out", written && current.accountsOut);
      await put("usage-pages", written && current.usagePages);
      await put("answers", written && current.answers);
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
    // A clock set back by a moment must not cost the last report. Half of the
    // time below stays for writing it.
    const gap = behind();
    if (gap > 0 && gap <= 100) {
      await delay(gap + 1);
    }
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
