# onepassword-app

Lets a person sign in to websites in iii's browser with the logins in their own 1Password, private vault included. It runs on the computer where they use the 1Password app and goes through 1Password's SDK, which asks the app: every sign-in is unlocked there by the person, with Touch ID, Windows Hello or their password. Nothing is moved to another vault, no 1Password token exists, and nothing of the account is stored on the machine iii runs on.

## Install

After `pnpm install` at the repository root, pack this worker. To try it, start the bundle on the scratch engine:

```sh
bundle="$(pnpm pack-worker onepassword-app)"
dir="$(mktemp -d)"
mkdir "$dir/onepassword-app"
tar -xzf "$bundle" -C "$dir/onepassword-app"
pnpm engine --with "$dir/onepassword-app"
```

For real use it runs on the person's own computer, not beside the engine. `III_URL` is the engine's worker address, reached over a private network:

```sh
mkdir -p ~/.local/share/onepassword-app
tar -xzf "$bundle" -C ~/.local/share/onepassword-app
cd ~/.local/share/onepassword-app && III_URL=ws://<engine>:49134 node dist/index.js
```

Keep it in a folder that stays: every sign-in starts a process from there.

It needs the 1Password desktop app on the same computer, and a `browser` worker with a `login_provider` setting.

1Password's prompt names the program that asks, which would be `node`. Start the worker with a copy of Node under a name of its own, and the prompt can be told from any other program's:

```sh
cp "$(node -p process.execPath)" "iii sign-in"
III_URL=ws://<engine>:49134 "./iii sign-in" dist/index.js
```

## Quickstart

1. In the 1Password app, turn on **Settings > Developer > Integrate with other apps**. For Touch ID, turn it on under **Settings > Security**.
2. Set `account` to the account's name, as the app shows it at the top of its sidebar.
3. Set `login_provider: onepassword-app` on the `browser` worker.
4. In iii's browser, click the sign-in field of a site you have a login for and choose **Show my 1Password logins**. Unlock 1Password, and pick the login.

## Configuration

Entry `onepassword-app`, or `<namespace>-onepassword-app` under Compose. A change applies on the next call.

| Setting | Default | What it does |
| --- | --- | --- |
| `account` | empty | The 1Password account to read, by its name in the app. Empty: no logins are offered |

## One sign-in

1. The `browser` worker asks for the logins of a page (`find`). This worker answers that 1Password is locked, and asks nobody anything.
2. The person chooses **Show my 1Password logins**. A new process starts and signs in through the 1Password app, which asks the person to unlock it. On a Mac, a small window beside that prompt says which website it is for, and has a **Stop** button.
3. The logins whose item names the site are listed, from every vault of the account: titles and usernames.
4. The person picks one, and the browser fetches the parts its form asks for (`release`): username, password, the current one-time code.
5. The process is ended once everything the login holds was handed over, when another sign-in starts, or 3 minutes after it was unlocked at the latest. It also ends when 1Password is locked again meanwhile: only the person's own click ever makes 1Password ask them.

**1Password unlocks a process, not a login.** For as long as that process lives it could read the whole account; this worker's code is what keeps it to the logins of one page. That is why each sign-in has a process of its own, and why it ends so soon. 1Password's prompt names the program, not the website: never approve one you did not just ask for.

## Which logins

- Only on https, or http on this machine for an item saved for http there.
- By the item's websites, with 1Password's own setting for each: "anywhere on website" covers the site's other hosts by the [Public Suffix List](https://publicsuffix.org), an exact one covers only that host and port, and "never" keeps the item off that host.
- At most 20 for one page. Archived items and other kinds of item are not offered.
- A login without a password is listed too: an account signed in with Google, Apple or another one. 1Password's "Sign in with" field cannot be read through its SDK, so the browser goes by the buttons on the page, or by a line of the item's notes such as `Google, sam@example.com`.
- Passkeys are not supported.

## Functions

Both answer only the worker named `browser` in this worker's own namespace. That is a check by name: iii's engine does not prove who a worker is, so a program that can reach the engine's port can take that name. It still gets nothing until the person unlocks 1Password on their computer for the site the window names. Keep the engine's port on a private network.

| Function | Does |
| --- | --- |
| `onepassword-app::logins::find` | `{ origin, unlock? }`: `{ locked: { title, message } }`, or with `unlock` the logins of that page once the person has unlocked 1Password |
| `onepassword-app::logins::release` | `{ id, origin, parts }`: the asked parts of a login `find` just offered |

A failure is a reply, `{ "error": { "code", "message" } }`, whose message is for the person: `ACCOUNT_NOT_SET`, `APP_MISSING`, `NOT_UNLOCKED`, `SIGN_IN_ENDED`, `LOGIN_NOT_FOR_PAGE`, `LOGIN_PART_MISSING`, `PAGE_NOT_SAFE`, `LOGINS_FORBIDDEN`, `CALLER_LOOKUP_FAILED` or `ONEPASSWORD_UNAVAILABLE`.

No password, code, title, username or site is in a trace or a log line of this worker.

## Permissions

No function is for agents: see [iii-permissions.yaml](https://github.com/JustYannicc/iii-workers/blob/main/workers/onepassword-app/iii-permissions.yaml).
