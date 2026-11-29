---
title: Two-step verification
description: "Every sign-in asks for a second factor: set up an authenticator app, keep your backup codes, add a passkey, confirm sensitive actions, and what to do if you lose your phone."
---

Stubwise asks for a **second factor** every time you sign in, for everyone,
whatever their role. Your password alone never opens the app: it only takes
you to the second step. If your password is ever stolen, your account — and
everything it can reach — stays protected.

Everything here is managed in **Preferences → Security**
(`https://DOMAIN/#/preferences/security`).

## Setting it up

The first time you sign in, right after the password, **Set up two-step
verification** walks you through three steps:

1. **Scan** the QR code with an authenticator app (any app that makes
   six-digit time-based codes works). If you can't scan it, type the key shown
   under the code.
2. **Confirm**: enter the first code the app shows.
3. **Save backup codes**: you get **10 backup codes**, shown **only now**.
   **Download** them or write them down, then **I've saved them**.

Then you are in. There is no way to turn two-step verification off: you can
replace a method, not remove the last one.

## Signing in

Enter your email and password, then the six-digit code from your app. If you
have a passkey you can **Use a passkey** instead, and **Use a backup code** is
always there. A code works only once: if you need another one right away, wait
for the app to show the next.

After **5 wrong codes in a row** the second step is **locked for 15 minutes**,
and you get a security alert. The lock affects only new sign-ins: sessions and
tokens that are already open keep working.

Signing in that takes longer than 10 minutes between the password and the
code starts over: enter the password again.

## The authenticator app

**Reconfigure** under **Authenticator app** sets up a new app (a new phone, for
example): scan the new code and confirm it with a code from the new app. Until
you confirm, your current app keeps working; after, its codes stop working.

## Backup codes

Each backup code works **once** and counts as a second factor, both at sign-in
and when you confirm a sensitive action. **Backup codes** shows how many are
left; when only a few remain, Stubwise reminds you at sign-in. **Make new
codes** gives you a new set of 10 and the old ones stop working at once. The
new codes are shown once.

## Passkeys

Under **Passkeys**, **Add passkey** asks for a name (for example "MacBook" or
"YubiKey"), then your computer asks for your fingerprint, face or security key.
You can rename or remove a passkey later. Passkeys are an addition, not a
replacement: the authenticator app stays set up.

A passkey belongs to the address of your instance, in the browser. In the
desktop app you sign in through the browser, so your passkeys work there too,
but you add and remove them from Stubwise **in the browser**.

## Confirming sensitive actions

Some actions ask for your second factor again if you haven't used it in the
last **10 minutes**. **Confirm it's you** asks for a code (or a passkey) and
then carries out the action; you won't be asked again for the next 10 minutes.
For example:

- your own security: changing your password or sign-in email, creating a
  personal token or the Claude Code command, setting up the authenticator app
  again, adding or removing a passkey, making new backup codes;
- other people's access: inviting someone, changing instance roles and project
  members, deactivating someone, creating a password reset link, resetting
  someone's two-step verification, changing someone's sign-in email;
- letting the desktop app sign in as you (**Allow** in the browser);
- other actions that change who can do what or hand out a secret, such as a
  new ingestion key or webhook secret, or deleting a project for good.

When you ask Claude to do one of these things, it asks for your code too.

**In the desktop app** the dialog asks for a code from your authenticator app
or a backup code — not a passkey — and the confirmation lasts 10 minutes for
that Mac only. It is recorded in your security log.

Personal access tokens (Claude Code, scripts) can **never** confirm these
actions: a stolen token can't create more tokens, invite people or change
roles.

## I lost my phone

- Sign in with a **backup code**, then **Reconfigure** the authenticator app in
  **Preferences → Security**.
- No backup codes left? Ask someone with the `users.manage` permission to reset
  your two-step verification: in **Administration → People** they open your
  page and choose **Reset two-step verification…**. They confirm with their own
  second factor; you are signed out everywhere and get a security alert; your
  access tokens keep working. At your next sign-in you set it up again. The
  reset is recorded in the change log, with who did it. Nobody can reset their
  own two-step verification this way.
- If you are the only administrator, whoever runs the server can reset it from
  the command line:

  ```bash
  docker compose exec server node dist/scripts/reset-second-factor.js --email you@example.com
  ```

  This also clears the lock; your sessions are closed, your tokens stay.

## Security alerts

You get a security alert — in the app's notifications, under **Account
security**, and as a push notification if you use the mobile app — when:

- someone else resets your two-step verification;
- someone else creates a password reset link for you;
- a passkey is added;
- new backup codes are made;
- the second step gets locked after too many wrong codes;
- your sign-in email changes.

These alerts reach only you and can't be turned off in
[notification preferences](/docs/app/preferences/#notifications).

**Preferences → Security → Security log** lists what happened to your account
— sign-ins, changes to your two-step verification, tokens, password and email
— with who did it when it wasn't you. The security log is kept for one year.
