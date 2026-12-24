// The pages for signing in with a passkey and for making one.
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";

import { escape, page, paragraph } from "./document.ts";
import type { Page } from "./document.ts";
import { DECIDE_PATH, REGISTER_PATH, SIGN_IN_PATH } from "./place.ts";

export type Asked =
  | { readonly create: PublicKeyCredentialCreationOptionsJSON }
  | { readonly get: PublicKeyCredentialRequestOptionsJSON };

/** What a button hands the page's script, for the device. */
export const asking = (asked: Asked) =>
  `data-passkey="${escape(JSON.stringify(asked))}"`;

const hidden = (name: string, value: string) =>
  `<input type="hidden" name="${name}" value="${escape(value)}">`;

export const signInPage = (asked: Asked, token: string, to: string): Page =>
  page(
    401,
    "Show that it's you",
    `<form method="post" action="${SIGN_IN_PATH}">${hidden("token", token)}${hidden("to", to)}<button name="step" value="sign-in" ${asking(asked)}>Continue</button></form>`
  );

export const nobodyYet = page(
  401,
  "No device can decide yet",
  paragraph(
    "Make a link on the computer that manages this installation, then open it on your phone."
  )
);

/** Opened from the link. The token is behind the "#", which a browser never sends by itself. */
export const linkPage = page(
  200,
  "Let this device decide",
  `${paragraph("After this, you can allow or deny what agents ask for on this device, with your fingerprint or its PIN.")}<form method="post" action="${REGISTER_PATH}">${hidden("link", "")}<button name="step" value="start">Continue</button></form>`
);

export const makePage = (asked: Asked, token: string): Page =>
  page(
    200,
    "Make a passkey for this device",
    `<form method="post" action="${REGISTER_PATH}">${hidden("token", token)}<button name="step" value="make" ${asking(asked)}>Make the passkey</button></form>`
  );

export const madePage = (synced: boolean) =>
  page(
    200,
    "This device can decide now",
    `${paragraph(
      synced
        ? "Its passkey may be copied to your other devices with the same account. Each still asks for your fingerprint or PIN."
        : "Its passkey stays on this device."
    )}<p><a href="${DECIDE_PATH}">See what is waiting</a></p>`
  );

export const linkOver = page(
  403,
  "This link no longer works",
  paragraph(
    "It works once, for ten minutes, and only the newest one does. Make a new link."
  )
);

export const notMade = page(
  403,
  "No passkey was made",
  paragraph("Open the link again. If it no longer works, make a new one.")
);

export const taken = page(
  403,
  "Another device decides already",
  paragraph(
    "Only one can. Remove its passkey first, on the computer that manages this installation, then make a new link."
  )
);

export const tooMany = page(
  429,
  "Too many tries",
  paragraph("Wait a minute, then open the link again.")
);

export const notSignedIn = page(
  403,
  "That didn't work",
  `<p><a href="${DECIDE_PATH}">Try again</a></p>`
);

/** Sends the browser on, signed in. */
export const signedIn = (to: string, cookie: string): Page => ({
  headers: { location: to, "set-cookie": cookie },
  html: "",
  status: 303,
});
