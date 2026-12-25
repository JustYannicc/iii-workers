// A host as a person reads it: `xn--exmple-cua.com` is exämple.com. A browser says a host in the first
// form only, and nothing it has without Node turns that back, so the letters are taken from it here.

/** The numbers of RFC 3492, section 5. */
const BASE = 36;
const LEAST = 1;
const MOST = 26;
const SKEW = 38;
const DAMP = 700;
const FIRST_BIAS = 72;
const FIRST_LETTER = 128;

/** What a letter or figure counts for: a to z, then 0 to 9; undefined for any other sign, or none. */
const valueOf = (sign: string | undefined) => {
  if (sign === undefined) {
    return;
  }
  const at = "abcdefghijklmnopqrstuvwxyz0123456789".indexOf(sign.toLowerCase());
  return at === -1 ? undefined : at;
};

/** How the next number is read after one that moved so far (section 6.1). */
const biasAfter = (moved: number, length: number, isFirst: boolean) => {
  let delta = Math.floor(moved / (isFirst ? DAMP : 2));
  delta += Math.floor(delta / length);
  let steps = 0;
  while (delta > ((BASE - LEAST) * MOST) / 2) {
    delta = Math.floor(delta / (BASE - LEAST));
    steps += BASE;
  }
  return steps + Math.floor(((BASE - LEAST + 1) * delta) / (delta + SKEW));
};

/** How far the next letter is from the last, and where the number for it ends; undefined for none. */
const movedBy = (
  signs: string,
  from: number,
  bias: number
): { readonly moved: number; readonly next: number } | undefined => {
  let moved = 0;
  let weight = 1;
  for (let at = from, step = BASE; ; at += 1, step += BASE) {
    const value = valueOf(signs[at]);
    if (value === undefined) {
      return;
    }
    moved += value * weight;
    const threshold = Math.min(MOST, Math.max(LEAST, step - bias));
    if (value < threshold) {
      return { moved, next: at + 1 };
    }
    weight *= BASE - threshold;
  }
};

/** What stands behind `xn--`, in its letters (section 6.2); undefined where it stands for none. */
const lettersOf = (written: string) => {
  const plain = written.lastIndexOf("-");
  const letters = Array.from(
    written.slice(0, Math.max(plain, 0)),
    (letter) => letter.codePointAt(0) ?? 0
  );
  let from = plain + 1;
  let bias = FIRST_BIAS;
  let letter = FIRST_LETTER;
  let at = 0;
  while (from < written.length) {
    const step = movedBy(written, from, bias);
    if (step === undefined) {
      return;
    }
    const length = letters.length + 1;
    const isFirst = from === plain + 1;
    at += step.moved;
    letter += Math.floor(at / length);
    if (letter > 0x10_ff_ff) {
      return;
    }
    at %= length;
    letters.splice(at, 0, letter);
    at += 1;
    bias = biasAfter(step.moved, length, isFirst);
    from = step.next;
  }
  return String.fromCodePoint(...letters);
};

/** A host with every part that starts with `xn--` in the letters it stands for. */
export const inLetters = (host: string) =>
  host
    .split(".")
    .map((part) =>
      /^xn--/iu.test(part)
        ? (lettersOf(part.slice("xn--".length)) ?? part)
        : part
    )
    .join(".");
