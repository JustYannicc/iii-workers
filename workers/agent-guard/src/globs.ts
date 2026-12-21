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

const namespaceOf = (pattern: string): string | undefined => {
  const slash = pattern.indexOf("/");
  if (slash <= 0) {
    return undefined;
  }
  const prefix = pattern.slice(0, slash);
  return /[*?]/u.test(prefix) ? undefined : prefix;
};

/** Whether `pattern` matches the call of `functionId` in `namespace`. */
export const matchesGlob = (
  pattern: string,
  functionId: string,
  namespace: string | undefined
): boolean => {
  const only = namespaceOf(pattern);
  if (only !== undefined) {
    return (
      namespace === only &&
      compile(pattern.slice(only.length + 1)).test(functionId)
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

const wildcardRule = (id: string, only: string | undefined, index: number) => {
  let expression: RegExp | undefined;
  const matches = (functionId: string, namespace: string | undefined) => {
    if (only !== undefined && only !== namespace) {
      return false;
    }
    expression ??= compile(id);
    return expression.test(functionId);
  };
  return { index, matches };
};

/**
 * Prepare one inventory read. Look up literal ids by namespace, then try only the wildcards
 * before the first literal hit. Nothing survives the read, including any compiled expressions.
 */
export const inventoryMatcher = (deny: readonly string[]) => {
  const patterns = [...deny];
  const exact = new Map<string | undefined, Map<string, number>>();
  const wildcards: ReturnType<typeof wildcardRule>[] = [];
  for (const [index, pattern] of patterns.entries()) {
    const only = namespaceOf(pattern);
    const id = only === undefined ? pattern : pattern.slice(only.length + 1);
    if (id.includes("*")) {
      wildcards.push(wildcardRule(id, only, index));
      continue;
    }
    const ids = exact.get(only) ?? new Map<string, number>();
    if (!ids.has(id)) {
      ids.set(id, index);
      exact.set(only, ids);
    }
  }
  return (
    functionId: string,
    namespace: string | undefined
  ): string | undefined => {
    const first = Math.min(
      exact.get(undefined)?.get(functionId) ?? patterns.length,
      exact.get(namespace)?.get(functionId) ?? patterns.length
    );
    for (const rule of wildcards) {
      if (rule.index >= first) {
        break;
      }
      if (rule.matches(functionId, namespace)) {
        return patterns[rule.index];
      }
    }
    return first === patterns.length ? undefined : patterns[first];
  };
};
