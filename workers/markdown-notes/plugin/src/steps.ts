// Small pieces the sync is built from: doing things one after another (a phone cannot hold a whole
// vault in memory, and the vault answers in order), and changing a record without mutating it.

/**
 * Runs `step` on each item in turn, each after the one before has finished; the results in order.
 * Each step resumes on a fresh stack after its `await`, so a long list does not deepen the stack.
 */
export const inOrder = async <T extends object | string, R>(
  items: readonly T[],
  step: (item: T) => Promise<R>,
  from = 0,
  done: R[] = []
): Promise<readonly R[]> => {
  const item = items[from];
  if (item === undefined) {
    return done;
  }
  done.push(await step(item));
  return await inOrder(items, step, from + 1, done);
};

/** `record` with `key` set to `value`, or without `key` when `value` is undefined. */
export const withKey = <V>(
  record: Readonly<Record<string, V>>,
  key: string,
  value: V | undefined
) =>
  value === undefined
    ? Object.fromEntries(
        Object.entries(record).filter(([name]) => name !== key)
      )
    : { ...record, [key]: value };

/** `record` with every key of `changes` set to its value, or left out where that is undefined. */
export const withKeys = <V>(
  record: Readonly<Record<string, V>>,
  changes: ReadonlyMap<string, V | undefined>
) => {
  const kept = Object.entries(record).filter(([name]) => !changes.has(name));
  const set = [...changes].filter(
    (entry): entry is [string, V] => entry[1] !== undefined
  );
  return Object.fromEntries([...kept, ...set]);
};
