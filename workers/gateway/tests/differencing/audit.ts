// A subtraction audit for published sums: whether any combination of published figures (added,
// subtracted, scaled) is an aggregate over fewer than three contributors.
//
// A variable is one member's draw in one cell (a 15-minute interval and a provider, say). A figure
// is a published number written as an integer combination of variables: totals and counts with
// coefficient 1, a per-head average scaled to integers, "remaining = limit - draw" as its draw
// part (constants drop out).
//
// For every set S of one or two members it computes dim(R ∩ V_S), R being the span of all figures
// and V_S the span of S's variables. A non-zero intersection means some combination of published
// figures depends on S alone: S is recoverable. Arithmetic is exact modulo a large prime, so a true
// dependency is never missed and a false one has negligible odds.

const PRIME = 2_147_483_647n;

type Row = Map<string, bigint>;

export interface Figure {
  readonly id: string;
  readonly terms: Readonly<Record<string, number>>;
}

export interface AuditInput {
  /** The member each variable belongs to. */
  readonly members: Readonly<Record<string, string>>;
  readonly figures: readonly Figure[];
}

export interface Recoverable {
  readonly members: readonly string[];
  readonly dimensions: number;
}

const reduce = (value: bigint) => ((value % PRIME) + PRIME) % PRIME;

const inverse = (value: bigint) => {
  let result = 1n;
  let base = reduce(value);
  let exponent = PRIME - 2n;
  while (exponent > 0n) {
    if (exponent % 2n === 1n) {
      result = (result * base) % PRIME;
    }
    base = (base * base) % PRIME;
    exponent /= 2n;
  }
  return result;
};

/** `target -= factor * source`, dropping what becomes zero. */
const subtractScaled = (target: Row, source: Row, factor: bigint) => {
  for (const [column, value] of source) {
    const next = reduce((target.get(column) ?? 0n) - factor * value);
    if (next === 0n) {
      target.delete(column);
    } else {
      target.set(column, next);
    }
  }
};

const leadingPivot = (row: Row, pivots: ReadonlyMap<string, Row>) =>
  [...row].find(([column, value]) => value !== 0n && pivots.has(column))?.[0];

/** The rank of sparse rows, by elimination. */
const rank = (rows: readonly Row[]) => {
  // Column -> fully reduced row with 1 at that column.
  const pivots = new Map<string, Row>();
  for (const source of rows) {
    const row = new Map(source);
    let lead = leadingPivot(row, pivots);
    while (lead !== undefined) {
      subtractScaled(row, pivots.get(lead) ?? new Map(), row.get(lead) ?? 0n);
      lead = leadingPivot(row, pivots);
    }
    const entries = [...row].filter(([, value]) => value !== 0n);
    const [first] = entries;
    if (first !== undefined) {
      const [column, value] = first;
      const scale = inverse(value);
      const reduced: Row = new Map(
        entries.map(([at, entry]) => [at, reduce(entry * scale)])
      );
      // Keep the pivots fully reduced against the new one.
      for (const pivot of pivots.values()) {
        const factor = pivot.get(column);
        if (factor !== undefined) {
          subtractScaled(pivot, reduced, factor);
        }
      }
      pivots.set(column, reduced);
    }
  }
  return pivots.size;
};

const setsOfOneOrTwo = (names: readonly string[]) =>
  names.flatMap((name, index) => [
    [name],
    ...names.slice(index + 1).map((other) => [name, other]),
  ]);

/**
 * Every set of one or two members some combination of `figures` depends on alone. A pair is
 * reported only when neither member is recoverable alone, since a single member makes every pair
 * holding them recoverable too.
 */
export const audit = ({ members, figures }: AuditInput): Recoverable[] => {
  const byMember = new Map<string, string[]>();
  for (const [variable, member] of Object.entries(members)) {
    byMember.set(member, [...(byMember.get(member) ?? []), variable]);
  }
  for (const figure of figures) {
    for (const variable of Object.keys(figure.terms)) {
      if (!Object.hasOwn(members, variable)) {
        throw new Error(
          `figure ${figure.id} uses unknown variable ${variable}`
        );
      }
    }
  }
  const rows: Row[] = figures.map(
    (figure) =>
      new Map(
        Object.entries(figure.terms).map(([variable, coefficient]) => [
          variable,
          reduce(BigInt(coefficient)),
        ])
      )
  );
  const spanned = rank(rows);
  const recoverable = setsOfOneOrTwo([...byMember.keys()].toSorted()).flatMap(
    (set) => {
      const variables = set.flatMap((member) => byMember.get(member) ?? []);
      const units = variables.map((variable): Row => new Map([[variable, 1n]]));
      const dimensions = spanned + variables.length - rank([...rows, ...units]);
      return dimensions > 0 ? [{ dimensions, members: set }] : [];
    }
  );
  const alone = new Set(
    recoverable.flatMap((found) =>
      found.members.length === 1 ? found.members : []
    )
  );
  return recoverable.filter(
    (found) =>
      found.members.length === 1 ||
      !found.members.some((member) => alone.has(member))
  );
};
