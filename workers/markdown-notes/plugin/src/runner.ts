// When the plugin syncs, and through which connection. One sync runs at a time; one asked for while
// another runs follows it. A move to another engine or device id waits for the running sync,
// closes the old connection and opens the new one; moves apply one at a time, in order, and no sync
// starts until the last one asked for is made, so a sync never runs through a connection that is
// on its way out or one that was only passed through.

/** Which engine, and as which device: what a sync's saved state belongs to. */
export interface Identity {
  readonly url: string;
  readonly device: string;
}

export interface Connection extends Identity {
  readonly close: () => Promise<void>;
}

export interface RunnerOptions<C extends Connection> {
  /** Opens a connection as `identity`, or none when there is nowhere to connect (no address). */
  readonly connect: (identity: Identity) => C | undefined;
  /** One sync through `connection`: whether it went through. It reports its own failures. */
  readonly sync: (connection: C) => Promise<boolean>;
  /** Asks for `syncNow` in `ms`, in place of the try asked for before. */
  readonly retry: (ms: number) => void;
}

/** How long after a sync that failed the next one comes, twice as long each time up to the last. */
const RETRY_MS = 5000;
const RETRY_AT_MOST_MS = 300_000;

export const createRunner = <C extends Connection>(
  options: RunnerOptions<C>
) => {
  let connection: C | undefined;
  let running: Promise<null> | undefined;
  let again = false;
  let moving = 0;
  let moves: Promise<null> = Promise.resolve(null);
  let stopped = false;
  let failed = 0;

  /** Syncs now, or after the running sync and any move asked for. */
  const syncNow = () => {
    const through = connection;
    if (stopped) {
      return;
    }
    if (running !== undefined || moving > 0) {
      again = true;
      return;
    }
    if (through === undefined) {
      return;
    }
    running = options
      .sync(through)
      .catch(() => false)
      .then((went) => {
        running = undefined;
        failed = went ? 0 : failed + 1;
        if (again) {
          again = false;
          syncNow();
        } else if (!went && !stopped) {
          // Being connected is not enough: an engine that has just started answers before the
          // vault's worker is back, and nothing else would ask again until the next edit.
          options.retry(
            Math.min(RETRY_MS * 2 ** (failed - 1), RETRY_AT_MOST_MS)
          );
        }
        return null;
      });
  };

  const isAt = (identity: Identity) =>
    connection !== undefined &&
    connection.url === identity.url &&
    connection.device === identity.device;

  /** The move itself: after the running sync, the old connection closed, the new one opened. */
  const make = async (identity: Identity) => {
    try {
      if (!isAt(identity)) {
        await running;
        const old = connection;
        connection = undefined;
        await old?.close();
        // A stop while this move waited ends it: nothing opens after the plugin stops.
        connection = stopped ? undefined : options.connect(identity);
      }
    } finally {
      moving -= 1;
    }
  };

  /**
   * Moves to `identity` unless the open connection already is it: compared with the connection,
   * never with settings, so a move that failed half way is made again.
   */
  const moveTo = async (identity: Identity) => {
    moving += 1;
    const move = moves
      .catch(() => null)
      .then(async () => {
        await make(identity);
        return null;
      });
    moves = move;
    try {
      await move;
    } finally {
      if (moving === 0 && again) {
        again = false;
        syncNow();
      }
    }
  };

  /** The engine answers again: what failed before says nothing about how long to wait now. */
  const reachable = () => {
    failed = 0;
  };

  /** Closes the connection for good: no sync starts and no connection opens after. */
  const stop = async () => {
    stopped = true;
    moving += 1;
    const old = connection;
    connection = undefined;
    await old?.close();
  };

  return { connection: () => connection, moveTo, reachable, stop, syncNow };
};
