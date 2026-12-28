// What web-sign-in.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const webSignInPhrases = {
  "web-sign-in.unknown-home": "Choose a website listed for {{suite}}.",
  "web-sign-in.choose-app":
    "Open Connections and choose the app account for this website.",
  "web-sign-in.no-app":
    "Sign in to the app account for {{suite}} first, then choose it for this website.",
  "web-sign-in.wrong-app":
    "This website account cannot be linked to that app account. Remove the website account first to start a new link.",
  "web-sign-in.linked":
    "Remove the linked website account before removing this app account.",
  "web-sign-in.no-tab":
    "The website did not open a sign-in for you to finish. Try again.",
  "web-sign-in.not-web":
    "{{suite}} is not signed in through a site's own pages",
  "web-sign-in.name-account":
    "Say which account this sign-in is for: there is one already.",
  "web-sign-in.no-keeper":
    "{{suite}}'s sign-in could not be started: signing in to websites is not running on this machine. Nothing for you to do; try again once it runs.",
  "web-sign-in.not-kept": "{{suite}} was not connected: {{why}}",
  "web-sign-in.not-started":
    "{{suite}}'s sign-in could not be started: signing in to websites did not answer. Try again in a moment.",
  "web-sign-in.not-continued":
    "{{suite}}'s sign-in could not go on: signing in to websites did not answer. Try again in a moment.",
  "web-sign-in.not-checked":
    "{{suite}}'s sign-in could not be checked: signing in to websites did not answer. Try again in a moment.",
  "web-sign-in.not-discarded":
    "{{suite}}'s sign-in could not be discarded: signing in to websites did not answer. Try again in a moment.",
  "web-sign-in.why.unknown-site":
    "This site's worker is not running on this machine, so its sign-in is not set up here.",
  "web-sign-in.why.route-unavailable":
    "This site goes out through an exit node, and the server's connection to it isn't up.",
  "web-sign-in.why.browser-unavailable":
    "iii's browser is not answering, so the sign-in page cannot open. Nothing for you to do; this comes back once the browser runs.",
  "web-sign-in.why.no-keeper":
    "Signing in to websites is not running on this machine. Nothing for you to do; this comes back once it runs.",
  "web-sign-in.why.not-answered":
    "Signing in to websites did not answer just now. Try again in a moment.",
  "web-sign-in.why.other":
    "This sign-in cannot start right now. Try again in a moment.",
  "web-sign-in.route.not-set-up":
    "This site goes out through an exit node, and the server's connection to it isn't set up yet. The Tailscale setup steps say what's missing.",
  "web-sign-in.route.down":
    "This site goes out through an exit node, and the server's connection to it isn't up. The Tailscale setup steps say what's missing.",
  "web-sign-in.route.exit-offline":
    "The exit node this site goes out through is offline. This comes back when it does.",
  "web-sign-in.route.starting":
    "The connection to the exit node this site goes out through is starting. Try again in a moment.",
  "web-sign-in.route.no-tailscale":
    "Tailscale on the server isn't answering, so this site can't go out through its exit node. This comes back once it runs.",
  "web-sign-in.route.browser-takes-no-proxy":
    "iii's browser here can't go out through an exit node, so this site can't sign in from here yet. Nothing for you to do.",
  "web-sign-in.route.elsewhere":
    "This site is set to sign in from another device, which iii can't do yet.",
  "web-sign-in.route.unknown":
    "This site can't sign in through its exit node right now. Try again in a moment.",
} as const satisfies Phrases<"web-sign-in">;
