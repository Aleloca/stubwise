---
title: Vault
description: "Keep project passwords in Stubwise, encrypted end to end: the Vault and a project's Credentials, the vault page in the browser, opening with a passkey or Touch ID, sharing, confirming access, the recovery kit and bulk import."
---

The **vault** keeps the passwords a project needs (hosting panels,
third-party services, test accounts) inside Stubwise, **encrypted end to end**.
Each password is encrypted on your device before it is saved, and decrypted on
the device of whoever reads it: the server only stores encrypted data and never
sees a password, nor a key that could open one.

Some things to know before you start:

- Only the **password** is encrypted. The service, label, URL, username and
  notes are stored in clear text, and the form says so: **never put secrets in
  the notes**.
- Credentials are never used by automation: no Claude run, AI chat, search,
  MCP tool or worker job can see them.
- You open the vault with a **passkey that supports PRF** (see
  [Compatible passkeys](#compatible-passkeys)) or, on the macOS app, with
  Touch ID on a paired Mac. An authenticator code or a backup code is not
  enough.
- The vault protects against stolen data (a copy of the database, a backup, a
  server that was switched off). It cannot protect you from a server that an
  attacker controls **while** you use it: like any web-based vault, that
  server could serve a modified page.

## Where you find it

- **Vault** in the rail (`https://DOMAIN/#/vault`): every credential you can
  read, in all your projects, with a search field and a filter by project.
- **Credentials** in a project's sections (`https://DOMAIN/#/p/ACQ/credentials`):
  the credentials of that project.
- **⌘K** has **Open the vault**, **Lock the vault** and **Find a credential**
  (and, on the macOS app, **Pair this Mac**).

Both entries appear only once the vault is active on the instance, and only
if you read at least one credential or can create one (`credentials.create`)
in that project — or, for **Vault**, in at least one project. A dot on the
entry means someone is waiting for you to confirm their access.

At the top of both pages sits the **vault bar**: one line that says the state
of the vault (locked, open, no key yet, key waiting for confirmation, not
activated) and offers the next step.

## Who can do what

Three project permissions govern credentials (see
[Roles and members](/docs/admin/roles-and-members/)): `credentials.create`,
`credentials.edit` (edit the clear-text fields and replace the password) and
`credentials.share`. Among the ready-made roles only **Project Lead** has
them; full admins have everything everywhere.

A person **reads** a credential when they are one of its readers: whoever
created it, every **full admin**, and the people or project roles it was shared
with. Reading is checked on every request: someone removed from the project, or
from a role a credential was shared with, stops reading it immediately.

People who can edit or share credentials also see the ones they don't read, so
they can manage them: the row says **You don't read this one** and never shows
the password.

## The vault page

Some steps don't happen inside the app but on the **vault page**,
`https://DOMAIN/vault/`: activating the vault, creating or recreating your
key, the recovery kit, pairing a Mac and choosing which passkeys open the
vault. It is a separate document with its own, stricter security policy: only
the vault's code runs in it, none of the app's. You always reach it with a full
page load — from the vault bar, from **Use for the vault** next to a passkey,
or from the Mac — never by switching pages inside the app. Without a session it
sends you to the app's sign-in and then back.

Its pages:

- `#/setup` — activating the vault (full admins) and your own vault key;
  regenerating the recovery kit (full admins);
- `#/passkeys` — **Passkeys for the vault**: which of your passkeys open it,
  and **Use for the vault** for the others;
- `#/recover` — **Use the recovery kit** (full admins only);
- `#/pair` — the browser side of **Pair this Mac**.

**Back to Stubwise** at the bottom returns to the Vault in the app.

## Activating the vault

A **full admin** activates the vault once for the whole instance. Until then
the vault bar says **The vault hasn't been activated on this instance yet.**,
and a full admin gets **Activate the vault**, which opens `#/setup` on the
vault page:

1. **Generate the recovery kit.** It is shown **once**: **Print** it or
   **Download** it and keep it outside Stubwise (not on the same server). See
   [The recovery kit](#the-recovery-kit).
2. Tick **I printed/saved the kit** and choose **Activate the vault**.
3. Touch your passkey: Stubwise creates your personal vault key. A passkey
   without PRF stops everything before the vault is activated.

The key of the admin who activates the vault is the only one confirmed
automatically, because nobody else could confirm it. Everyone else's key —
other admins included — needs a confirmation (see
[Confirming access](#confirming-access)).

## Your vault key

Everyone creates their **vault key** once. When you don't have one, the vault
bar says so and offers **Create your key** (on the macOS app, **Open in the
browser**): it opens `#/setup` on the vault page, where you touch your
passkey. Your private key is encrypted with a secret that only your passkey can
produce, and it is opened only on your device.

A new key starts **waiting for confirmation**: tell a Project Lead or a full
admin that you created it, so they can confirm it's really you. The vault bar
shows **Your key fingerprint** while you wait: read it to whoever confirms.
Credentials shared with you reach you after that confirmation.

## Opening and locking the vault

### In the browser

On a **locked** vault, **Open with passkey** in the vault bar opens it in that
tab. The bar then says **Open · closes after 15 minutes without use**, with
**Lock** next to it. Every opening has limits that nothing can move: it closes
after 15 minutes without use, 60 minutes after it was opened, or after 30
passwords shown or copied, 10 shares or 10 password changes; then you touch
your passkey again. In the browser, sleep and screen lock close it when you
come back. Locking reaches the server too, and applies to the whole sign-in
session, so the vault locks in your other tabs as well.

The key never leaves a dedicated, isolated part of the page, and is never
written to the browser's storage.

### On the macOS app

The macOS app opens the vault with **Touch ID**, once the Mac is paired. This
works only when the instance allows it (`VAULT_DESKTOP=on` in the server's
environment, off by default) and on the signed build of the app, on a Mac with
the Secure Enclave. Otherwise the vault bar offers **Open in the browser**,
which opens the Vault in your system browser, where you use your passkey.

**Pair this Mac** (from the vault bar or ⌘K) shows **This Mac's key** and opens
the browser on the vault page: type there the **last 4 characters** of the key
the Mac shows, choose **Pair this Mac** and touch your passkey. The pairing
expires in 10 minutes. The browser page never shows the key itself: if your Mac
isn't showing one, close the page — someone may be trying to read your
passwords. Your vault key has to be confirmed before you can pair a Mac.

The Macs that open your vault are listed in **Preferences → Security → Macs
that open the vault**: **Forget this Mac** for the current one, **Remove** for
another (with a confirmation of your identity). Removing a Mac only stops it
opening the vault: it stays signed in, and you get a security alert. A full
admin can remove someone else's Mac from that person's page in
**Administration → People**; the person is told, and it's recorded in the
change log.

## Compatible passkeys

The vault needs a passkey that supports the **PRF extension**, which lets the
passkey produce a secret for the vault. Passkeys that do:

- **iCloud Keychain** (Safari on macOS and iOS, recent versions);
- **Google Password Manager** (Chrome);
- recent hardware security keys.

Add a passkey in **Preferences → Security** (see
[Two-factor sign-in](/docs/app/two-factor/)). If you use a passkey that does
not support PRF, Stubwise says so and **changes nothing**: add a compatible
passkey and try again with that one.

### Adding another passkey to the vault

Every passkey that opens the vault does so independently. A passkey you add
**after** creating your vault key doesn't open the vault yet: in
**Preferences → Security**, next to it, choose **Use for the vault** (or open
**Passkeys for the vault** on the vault page), then touch first a passkey that
already opens the vault and then the new one. Add at least two passkeys, on
different devices, so that losing one doesn't lock you out. Every passkey added
to the vault sends you a security alert.

If you lost every passkey that opened your key, remove them from
**Preferences → Security**: once no remaining passkey opens your key, `#/setup`
offers **Recreate the vault key**. The new key needs a confirmation again, and
the credentials you could read go back to "waiting" until someone confirms it.

## Showing and copying a password

Use **Show** or **Copy** next to a credential. If the vault is locked, they ask
to open it first.

- **Show** reveals the password in the row; **Hide** hides it again. It goes
  back to dots by itself when the vault locks.
- **Copy** puts it on the clipboard, which is **cleared after 30 seconds** (in
  the browser, when the tab is in front). Your system's clipboard history may
  keep it.

Clicking a row opens its details: service, label, URL, username (with its own
copy button), password and notes, then **Readers** and **Access log**.

Every show and every copy is recorded in the **Access log**, with where it
came from (**from the browser** or **from the Mac**). The log of a single
credential is in its details and its **⋯** menu; the log of the whole project
is in the **⋯** of the Credentials section. Both are visible to whoever can edit
or share credentials.

Opening many passwords in a short time has a limit: at the 10th different
password in 10 minutes you and the other full admins get an alert, and beyond
20 new ones wait a few minutes (the ones you already opened stay readable).

## Creating and editing credentials

With `credentials.create`, **New credential** asks for the **Service** and the
**Password**, plus optional **Label**, **URL**, **Username** and **Notes**. On
the Vault page it first asks for the **Project**. The password is encrypted on
your device for every reader (you and the full admins, plus the recovery kit)
before it is sent.

With `credentials.edit`, **Edit** changes the clear-text fields; filling in the
password replaces it (leave it empty to keep the current one). Changing the
password needs the vault open. If someone's access changes while you save,
Stubwise encrypts again for the current readers and says so.

**Delete…** in a credential's **⋯** removes it for everyone who reads it.

## Sharing

To share a credential you need `credentials.share` **and** you must be able to
read it yourself: sharing re-encrypts the credential's key for the new readers
on your device, so only someone who can open it can pass it on.

Open **Readers** on the credential and, in **Share with**, choose a **person**
or a **project role** (everyone with that role in the project, now and later).
**Who reads it** lists the readers with why they read it (**created it**,
**full admin**, a role, **added directly**), and who is waiting:

- **waiting: no vault key yet** — the person hasn't created their key yet;
- **waiting: their key needs confirmation** — see below;
- **waiting for a copy of the key** — their key is confirmed, and the next
  reader who confirms access passes the credential on.

## Confirming access

A person never starts reading a credential on their own: someone who already
reads it (with `credentials.share`), or a full admin, has to **confirm** that
their vault key is really theirs. This is what stops a stolen login: creating a
key in someone's name takes only their password and second factor.

When someone is waiting, a line under the vault bar says how many, with
**Review**. For each person you see when the key was created, the device, the
**key fingerprint** and how many credentials they would receive. Before
confirming, **check with the person — in person or on the phone —** that the
date, the device and the fingerprint match what they see. Then **Confirm**
(**Yes, I checked: confirm**): the credentials you can pass on are encrypted
for them on your device. **Reject** if the key isn't theirs: they receive
nothing and have to create a new key.

You can't confirm or reject your own key: someone else has to. Nobody confirms
a key "empty": confirming always passes at least one credential, so a key shows
up for confirmation only once a credential is shared with it.

Confirming, rejecting, sharing and removing a reader need the vault open, and
your device proves to the server, with your own key, that it is really you. In
the browser, confirming, rejecting and removing a reader also ask for a fresh
touch of your passkey; on the Mac, sharing, removing, confirming and rejecting
each ask for Touch ID. A stolen login without your passkey can't pass access to
anyone.

## Revoking access

**Remove** a person or a role from **Readers**, or remove the person from the
project: they stop reading the credential immediately. But if they already saw
or copied the password, it can't be taken back: **change the password** on the
service and then in Stubwise (**Edit**, or **Change the password** right after
removing). The new password is encrypted only for the current readers.

## The recovery kit

The recovery kit is the text you saved when the vault was activated. It can
open the key of every credential, so: **whoever has the kit and the database
can read every credential**. Keep it as the most valuable thing of the
instance, offline. Stubwise has no way to show it again.

A full admin uses it on the vault page, **Use the recovery kit** (`#/recover`),
when nobody else can confirm access — for example the only admin who lost their
passkeys (recreate the key, then confirm it with the kit), or after a domain
change. The kit is pasted in the page and read only on your device: it is never
sent to the server, and it is forgotten when you leave the page or after 10
minutes. The server checks that you really have the kit with a one-time
challenge, and every confirmation with the kit asks for a touch of your passkey
(or, without one, the code from your authenticator app). The kit only
**confirms access waiting for a confirmation**, never shows a password; every
use is recorded in the security log and reported to the other full admins.

If the kit is lost or might have been seen, a full admin regenerates it from
**Regenerate the recovery kit** on `#/setup`, with the vault open. The new kit
is shown once (print or save it, then **Replace the recovery kit**); the key of
every credential is re-encrypted for it, and the old kit stops working at once.
It works only if you can read **every** credential of the instance: otherwise
the page says what you are missing. The other full admins are notified.

Passwords are lost for good only if every reader, every admin **and** the kit
are lost.

## Importing credentials from a file

To insert many credentials at once there is an example script in the
repository, `packages/vault-crypto/scripts/vault-insert-example.mjs`. It reads
a CSV file, **encrypts each password on your computer** and creates the
credentials through the API with a personal access token, so the server never
receives a password in clear text.

The CSV has a header row; the columns, in any order, are `service` and
`password` (required) and `label`, `url`, `username`, `notes` (optional). Use
commas as separators, UTF-8, and double quotes around a value that contains
commas, quotes or line breaks (a quote inside a value is written twice: `""`).

```csv
service,label,url,username,password,notes
Hosting panel,production,https://panel.example.com,ops@example.com,"p4ss,word",
```

From the root of a checkout of the Stubwise repository, with dependencies
installed:

```sh
pnpm --filter @stubwise/vault-crypto build
STUBWISE_URL=https://stubwise.example.com STUBWISE_TOKEN=stw_pat_... \
  node packages/vault-crypto/scripts/vault-insert-example.mjs <projectId> passwords.csv
```

The token's owner needs `credentials.create` in the project. The script prints
only counts, row numbers and error codes, never a value from the file. If the
set of readers changes while it runs (an admin confirms a key, for example),
the server refuses the write and returns the current readers; the script
re-encrypts and retries once.

**Do not let an AI assistant read the CSV.** If you run the script from Claude
Code (or a similar tool), give it only the file path and the command: never ask
it to open, show, check or fix the file, because whatever it reads leaves your
computer. Write the file yourself, run the script, then **delete the file**.

A personal access token can create credentials, replace passwords, edit and
delete them, but it can **never** read a password, share, confirm access or use
the recovery kit. Those need a browser session — or the macOS app with a paired
Mac, which can show, copy, share and confirm like the browser but never
activates the vault, uses the kit or creates a key.

## Changing the domain

Passkeys are bound to the domain of the instance (`PUBLIC_URL`). If the domain
changes, **every passkey stops working**, so nobody can open the vault with
theirs. To recover:

1. Everyone signs in (with the authenticator app or a backup code), and in
   **Preferences → Security** removes the old passkeys and adds a new one.
2. Everyone opens the vault page and chooses **Recreate the vault key**.
3. A full admin uses the **recovery kit** to confirm the new keys (their own
   included), then the others confirm each other as usual.

Plan a domain change with the kit at hand.
