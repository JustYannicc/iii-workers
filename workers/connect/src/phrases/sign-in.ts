// What sign-in.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const signInPhrases = {
  "sign-in.no-identity":
    "{{service}} accepted the sign-in but would not say who signed in ({{detail}}). Nothing was saved.",
  "sign-in.invalid-id-token": "missing or invalid ID token",
  "sign-in.no-answer": "no answer",
  "sign-in.no-way-to-ask": "it has no way to ask",
  "sign-in.takes-key":
    "{{service}} takes a key rather than a sign-in. Link its key on the Connections page in iii's console.",
  "sign-in.busy":
    "Too many sign-ins were started and not finished. Wait a few minutes and try again.",
  "sign-in.not-set-up":
    "Nobody can sign in to {{suite}} here yet. Whoever runs this engine has to set up its OAuth app once; the README of connect says how.",
  "sign-in.unavailable":
    "This sign-in is no longer available here. Start again from the Connections page.",
  "sign-in.client-not-set":
    "The OAuth client asked for is not set for {{suite}} here, so no sign-in starts. Pick one of the clients set on the Connections page.",
  "sign-in.bound-client-gone":
    "The OAuth client this account signed in with is no longer set for {{suite}}. Sign it in again with a client picked on the Connections page.",
  "sign-in.refused-at-start":
    "{{suite}} answered, but refused to start the sign-in. Trying again right away won't change that.",
  "sign-in.not-reached":
    "{{suite}} could not be reached to start the sign-in. Try again in a moment.",
  "sign-in.renew-widens":
    "Signing in again renews only what this {{suite}} account has on. Turn other services on from its row instead.",
  "sign-in.renewal-lost-kept":
    "{{suite}} changed while this account was being signed in again, so it was not saved. Its new sign-in could not be taken back yet; connect takes it back on its next check. Sign in again from its row.",
  "sign-in.finishing":
    "Another sign-in of this {{suite}} account is still finishing. Try again in a moment.",
  "sign-in.renew-no-store":
    "None of the stores this {{suite}} account was connected for is offered any more, so it cannot be signed in again as it was. Remove it and connect it afresh.",
  "sign-in.account-changed":
    "{{suite}} changed while this account was being signed in, so nothing of it was kept. Start the sign-in again.",
  "sign-in.renewal-lost":
    "{{suite}} changed while this account was being signed in again, so nothing of it was kept. Sign in again from its row.",
  "sign-in.agents-alone":
    "This goes with an account of {{suite}} that is connected. Connect that first, then try again.",
  "sign-in.agents-off":
    "Signing accounts in for agents is switched off on this server.",
  "sign-in.agents-nothing":
    "None of the services on for this account has tools for agents, so there is nothing to ask for.",
  "sign-in.agents-gone":
    "The account this was for was removed or changed meanwhile, so nothing was connected for agents.",
  "sign-in.expired":
    "This sign-in took too long or was already finished. Start it again from the Connections page in iii's console.",
  "sign-in.declined":
    "{{suite}} was not connected, because access was declined there.",
  "sign-in.redirect-mismatch":
    "{{suite}} refused the redirect URI. Check the allowed addresses for this client.",
  "sign-in.app-lacks-rights":
    "{{suite}} refused the rights this sign-in asks for. Its OAuth app may lack some of them: add them to the app, then try again.",
  "sign-in.not-completed":
    "{{suite}} did not complete the sign-in. Try again in a moment.",
  "sign-in.replaced":
    "A newer sign-in for this {{suite}} account took this one's place.",
  "sign-in.overtaken":
    "Another sign-in connected this {{suite}} account first, and not everything is as chosen here. Check what it may do.",
  "sign-in.removed-meanwhile":
    "The {{suite}} account this sign-in began with was removed before it finished. Connections shows what is connected.",
  "sign-in.unconfirmed":
    "The {{suite}} sign-in went through, but the connection is not confirmed yet.",
  "sign-in.withheld":
    "{{suite}} was not connected: it was not given the access {{services}} {{need}}. Try again and allow it.",
  "sign-in.would-turn-off":
    "{{suite}} did not allow everything {{services}} {{need}}, so nothing was changed and this account keeps what it has. Try again and allow everything on its page.",
  "sign-in.not-for-account":
    "{{services}} cannot be used with this account, so nothing was connected. Tick something else, or sign in with another account.",
  "sign-in.needs": "needs",
  "sign-in.need": "need",
  "sign-in.none": "",
  "sign-in.one": "{{service}}",
  "sign-in.more": "{{service}} and {{rest}}",
  "sign-in.other-site":
    "This account is connected to another address now. Use Add account for this one.",
  "sign-in.wrong-person":
    "This browser signed in to another account of {{suite}} than this one. Sign out of {{suite}} in this browser, then try again and sign in to this account.",
  "sign-in.already-connected":
    "This account of {{suite}} is already connected under another name. To connect a different {{suite}} account, sign out of {{suite}} in this browser first, then try again.",
  "sign-in.not-saved":
    "The sign-in worked but could not be saved here. Try again in a moment.",
} as const satisfies Phrases<"sign-in">;
