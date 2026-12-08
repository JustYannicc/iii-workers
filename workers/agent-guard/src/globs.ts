// The harness's glob rule for function ids, so a list here means what it means in a session's
// own deny list: `*` stands for any run of characters, a bare pattern matches the id in every
// namespace, and `<namespace>/<pattern>` matches it in that namespace only.

const compile = (pattern: string): RegExp =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&"))
      .join(".*")}$`,
    "u"
  );

/** Whether `pattern` matches the call of `functionId` in `namespace`. */
export const matchesGlob = (
  pattern: string,
  functionId: string,
  namespace: string | undefined
): boolean => {
  const slash = pattern.indexOf("/");
  if (slash > 0 && !/[*?]/u.test(pattern.slice(0, slash))) {
    const only = pattern.slice(0, slash);
    return (
      namespace === only && compile(pattern.slice(slash + 1)).test(functionId)
    );
  }
  return compile(pattern).test(functionId);
};

/** The first pattern of `patterns` that matches, if any. */
export const firstMatch = (
  patterns: readonly string[],
  functionId: string,
  namespace: string | undefined
): string | undefined =>
  patterns.find((pattern) => matchesGlob(pattern, functionId, namespace));
