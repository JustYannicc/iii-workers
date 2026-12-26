// What the pages say about a second device that asks to decide.
import { ago } from "./always-page.ts";
import { escape, page, paragraph } from "./document.ts";
import type { Page } from "./document.ts";
import { deviceOf } from "./passkeys.ts";
import { DECIDE_PATH, DEVICE_PATH } from "./place.ts";
import { asking } from "./sign-in-page.ts";
import type { Asked } from "./sign-in-page.ts";
import { codeOf, WAITS_MS } from "./waiting-device.ts";
import type { Waiting } from "./waiting-device.ts";

const code = ({ passkey }: Pick<Waiting, "passkey">) =>
  `<p class="code">${escape(codeOf(passkey))}</p>`;
/** A passkey in the person's account is not only on the device in front of them. */
const alsoElsewhere = ({ passkey }: Pick<Waiting, "passkey">) =>
  passkey.synced
    ? paragraph(
        "Its passkey may be copied to other devices with the same account. Each still asks for a fingerprint or PIN."
      )
    : "";
const saysItIs = ({ passkey }: Pick<Waiting, "passkey">) => {
  const device = deviceOf(passkey);
  return device === undefined ? "" : ` and says it is ${device}`;
};
const toList = `<p><a href="${DECIDE_PATH}">See what is waiting</a></p>`;

/** On the new device: it has its passkey, which opens nothing yet. */
export const waitsPage = (waiting: Pick<Waiting, "passkey">): Page =>
  page(
    200,
    "Now say yes on your other device",
    `${paragraph("Open Inbox on the device that decides already. It has to show this code:")}${code(waiting)}${paragraph("Until you say yes there, this device can see and decide nothing. It waits ten minutes.")}${alsoElsewhere(waiting)}<p><a href="${DECIDE_PATH}">I said yes: sign in here</a></p>`
  );

/** On the list of the device that decides already. */
export const deviceSection = (
  waiting: Waiting | undefined,
  devices: number
) => {
  if (waiting !== undefined) {
    return `<div class="note">${paragraph("A second device asks to decide too.")}<p><a href="${DEVICE_PATH}">Look at it</a></p></div>`;
  }
  return devices > 1 ? paragraph(`${devices} devices can decide here.`) : "";
};

/** The question, on the device that decides already. */
export const devicePage = (
  waiting: Waiting,
  now: number,
  offer: { readonly add: Asked; readonly token: string }
): Page =>
  page(
    200,
    "Let a second device decide?",
    `${paragraph(`It asked ${ago(waiting.until - WAITS_MS, now)}${saysItIs(waiting)}. Say yes only if the new device in front of you shows this code:`)}${code(waiting)}${paragraph("It could then see and allow everything you can here, each time with its own fingerprint or PIN. If the code is another one, or this wasn't you, say no.")}${alsoElsewhere(waiting)}<form method="post" action="${DEVICE_PATH}"><input type="hidden" name="token" value="${escape(offer.token)}"><button name="device" value="no">No</button><button name="device" value="add" ${asking(offer.add)}>Yes, let it decide</button></form>`
  );

export const deviceAdded = page(
  200,
  "Both devices can decide now",
  `${paragraph("Sign in on the new one. To take a device out again, remove its passkey on the computer that manages this installation.")}${toList}`
);
export const deviceRefused = page(
  200,
  "It can't decide",
  `${paragraph("Its passkey counts for nothing. It would need a new link to ask again.")}${toList}`
);
export const deviceGone = page(
  410,
  "No device is asking any more",
  `${paragraph("Nothing was changed. It waited too long, was answered already, or a newer link took its place.")}${toList}`
);
export const deviceNotProven = page(
  403,
  "That didn't work",
  `${paragraph("The new device can't decide yet.")}<p><a href="${DEVICE_PATH}">Try again</a></p>`
);
