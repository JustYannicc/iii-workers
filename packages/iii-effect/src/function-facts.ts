// What a package a worker runs says about the process on every function's metadata, beside
// keys_guarded: person-approval's receipt key, so a listing of the engine's functions shows it per
// worker. Set when the package loads, before `serve` registers anything; a later change reaches only
// functions registered after it.
const facts = new Map<string, string>();

/** Put `key: value` on the metadata of every function this process registers from now on. */
export const setFunctionFact = (key: string, value: string): void => {
  facts.set(key, value);
};

/** The facts set so far, as one object. */
export const functionFacts = (): Readonly<Record<string, string>> =>
  Object.fromEntries(facts);
