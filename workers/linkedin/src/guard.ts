// What a call tells iii's rules: whether it reads or writes, and for which account.
export const guardOf = <Effect extends "read" | "write">(effect: Effect) => ({
  facts: ({ account: name }: { readonly account?: string }) =>
    name === undefined ? { effect } : { account: name, effect },
});
