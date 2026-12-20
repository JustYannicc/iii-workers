// What steps-*.ts say, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const stepsPhrases = {
  "steps.description-only":
    "a service whose worker signs it in step by step is described by its id, its name and its auth alone: no API, address, identity, site, suite, delivery or inputs",
  "steps.auth-only":
    "a worker_steps sign-in's auth holds type, kept and accounts, and nothing else",
  "steps.no-worker": "the engine named no worker for this registration",
  "steps.worker-named":
    "{{service}} may be signed in by its own steps only from the worker named for it, or the one whoever runs the engine pins for it",
  "steps.kind-taken":
    "{{service}} is already registered with a sign-in connect keeps, so its worker's own steps cannot take its place",
  "steps.kind-steps":
    "{{service}} is signed in by its own worker's steps, so it cannot be registered with a sign-in connect keeps",
  "steps.ended": "This sign-in has ended. Start again.",
  "steps.ended-elsewhere":
    "This sign-in went on on another page, or was stopped there. Start again here.",
  "steps.elsewhere":
    "{{service}} is being signed in on another page. Finish it there, or start again here.",
  "steps.not-running":
    "{{service}} cannot sign in right now: it is not running here. Try again once it is.",
  "steps.not-answering":
    "{{service}} did not answer, so nothing changed. Try again.",
  "steps.refused": "{{service}} did not finish the sign-in. Start again.",
  "steps.unavailable":
    "{{service}} can't be signed in on this machine right now.",
  "steps.tab-gone":
    "The sign-in page did not open in iii's browser. Start again.",
  "steps.forget-not-answering":
    "{{service}} did not answer the sign-out, so it may still be signed in on this machine. Try again.",
  "steps.forget-not-running":
    "{{service}} is not running here, so the sign-out did not get an answer and it may still be signed in on this machine. Try again once it runs.",
  "steps.connected": "{{service}} is connected.",
  "steps.sign-in-once-running": "Sign in again once {{service}} is running.",
  "steps.sign-in-once-checked":
    "Sign in again once {{service}} can be checked.",
  "steps.already-connected":
    "{{service}} signed in as someone already connected here under another account. Nothing was added, and that sign-in was signed out again.",
  "steps.already-connected-unanswered":
    "{{service}} signed in as someone already connected here under another account. Nothing was added, but {{service}} did not answer when asked to sign that out, so it may still be on. Remove it below.",
  "steps.sign-out-unanswered":
    "{{service}} did not answer, so this sign-in may still be on. Remove it.",
  "steps.wrong-person":
    "{{service}} signed in as someone other than this account. Sign it in again as the same person.",
  "steps.wrong-person-unanswered":
    "{{service}} signed in as someone other than this account, and did not answer when asked to sign that out, so it may still be on. Remove it, then sign it in again as the same person.",
  "steps.still-connected":
    "{{service}} is already connected. To use a different account, remove this one first, then connect again.",
  "steps.one-account-there":
    "{{service}} keeps one account on this machine, and one is there already. Sign it in again, or remove it first, then connect again.",
  "steps.use-another-account":
    "To use a different account, remove this one first, then connect again.",
  "steps.qr-too-large":
    "{{service}} showed a QR code this page cannot draw. Try again in a moment.",
  "steps.field.phone": "Phone number",
  "steps.field.password": "Password",
  "steps.field.code": "Code",
  "steps.field.text": "Your answer",
  "steps.instead": "Sign in another way",
  "steps.removed": "One of your {{service}} accounts was removed.",
  "steps.needs-sign-in":
    "One of your {{service}} accounts needs signing in again.",
  "steps.report.sign-in-again":
    "{{service}} signed this account out. Sign in again.",
  "steps.report.permission-missing":
    "{{service}} is signed in, but lacks something it needs. Sign in again.",
  "steps.report.unavailable":
    "{{service}} could not be reached on this machine when it checked.",
  "steps.report.does-not-work":
    "{{service}} says this account does not work. Sign in again.",
} as const satisfies Phrases<"steps">;
