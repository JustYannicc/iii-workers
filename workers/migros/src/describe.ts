// What a person reads when approval-gate holds a spending call for them: one line each, with
// what happens, from which account, and for how much. Built from the call's decoded arguments, so
// defaults the contract adds are part of what is shown.
import { implementDescription } from "person-approval";

import {
  describeCancelOrder,
  describeEditOrder,
  describePlaceOrder,
  describeRedeemVoucher,
  describeReslotOrder,
} from "./contracts.ts";
import type {
  cancelOrder,
  editOrder,
  placeOrder,
  redeemVoucher,
  reslotOrder,
} from "./contracts.ts";

const chf = (centimes: number) => `CHF ${(centimes / 100).toFixed(2)}`;
const accountOf = (account: string | undefined) =>
  account === undefined
    ? "the default Migros account"
    : `Migros account ${account}`;
const when = (slot: { readonly start: string; readonly end: string }) =>
  `${slot.start} to ${slot.end}`;

export const describePlaceOrderLive = implementDescription(
  describePlaceOrder,
  (input: typeof placeOrder.input.Type) => {
    const items = input.lines.reduce((sum, line) => sum + line.quantity, 0);
    const where =
      input.kind === "delivery"
        ? `delivered to ${input.address?.label ?? "the account's default address"}`
        : `picked up${input.slot.place === undefined ? "" : ` at ${input.slot.place}`}`;
    return `Place an order of ${items} items (${input.lines.length} products) from ${accountOf(input.account)}, ${where}, ${when(input.slot)}, paid by ${input.payment}: ${chf(input.total)} (fees ${chf(input.fees)})`;
  }
);

export const describeReslotOrderLive = implementDescription(
  describeReslotOrder,
  (input: typeof reslotOrder.input.Type) =>
    `Move order ${input.order} of ${accountOf(input.account)} to ${when(input.slot)}: fee ${chf(input.fee)}, new total ${chf(input.total)}`
);

export const describeEditOrderLive = implementDescription(
  describeEditOrder,
  (input: typeof editOrder.input.Type) => {
    const changes = input.changes
      .map((change) =>
        change.quantity === 0
          ? `remove ${change.product}`
          : `${change.quantity} of ${change.product}`
      )
      .join(", ");
    return `Change order ${input.order} of ${accountOf(input.account)}: ${changes}; new total ${chf(input.total)}`;
  }
);

export const describeCancelOrderLive = implementDescription(
  describeCancelOrder,
  (input: typeof cancelOrder.input.Type) =>
    `Cancel order ${input.order} of ${accountOf(input.account)}; the shop refunds ${chf(input.total)}`
);

export const describeRedeemVoucherLive = implementDescription(
  describeRedeemVoucher,
  (input: typeof redeemVoucher.input.Type) =>
    `Spend Cumulus voucher ${input.voucher} of ${accountOf(input.account)} (always refused: vouchers are spent in the shop's own checkout)`
);
