// Arguments that say where something goes, told by the last word of their name.
const WHERE =
  /(?:^|_|-)(?:address(?:es)?|bcc|cc|channel|chat|domain|email|endpoint|host|href|link|phone(?:_number)?|recipients?|to|uri|urls?|webhook)$/u;

const snake = (name: string) =>
  name.replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, "_").toLowerCase();

/** Whether an argument of that name is a recipient or an address. */
export const saysWhere = (name: string): boolean => WHERE.test(snake(name));
