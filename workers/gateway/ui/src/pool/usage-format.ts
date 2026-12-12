const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const dollars = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** "12.4M", "860K", "312". */
export const tokens = function tokens(value: number): string {
  return compact.format(Math.max(0, value));
};

/** "$84.20"; under a cent reads "<$0.01" so a tiny spend never looks free. */
export const cost = function cost(value: number): string {
  if (value <= 0) {
    return "$0.00";
  }
  if (value < 0.01) {
    return "<$0.01";
  }
  return dollars.format(value);
};
