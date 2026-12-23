---
name: onepassword-app
description: >-
  Lets a person sign in to websites in iii's browser with the logins in the 1Password app on their own computer. It has nothing for an agent to call; reach for this page only to explain why no saved login is offered.
---

# onepassword-app

A login provider for the `browser` worker, run on the computer where the person uses 1Password. When they click a sign-in field in iii's browser and ask for their logins, 1Password asks them to unlock it on that computer; they pick a login, and it is filled in. Nothing is copied out of 1Password beforehand or kept afterwards.

## When to Use

- A person asks why iii's browser offers no saved login: the worker has to be connected (their computer awake and on the network), its `account` setting filled, and `login_provider: onepassword-app` set on the `browser` worker.

## Boundaries

- Do not call its functions: they answer only the `browser` worker, for a person at the page, and refuse every other caller with `LOGINS_FORBIDDEN`. No agent can list, unlock or fill a login.
- Never ask the person to unlock 1Password for something they did not start themselves.
- It is not for keys and tokens: those go through the `secrets` worker.

## Functions

None for agents. `onepassword-app::logins::find` and `onepassword-app::logins::release` are the `browser` worker's.
