---
title: Preferences
description: Your own settings — notifications project by project, account and password, two-step verification, personal access tokens, the Claude Code command, language and theme.
---

**Preferences** holds the settings that are yours alone: none of its sections
depends on a permission. Open it from the profile menu at the bottom of the
rail, or go to `https://DOMAIN/#/preferences/<section>`. The column lists six
sections:

| Section | Address |
| --- | --- |
| **Notifications** | `#/preferences/notifications` |
| **Account** | `#/preferences/account` |
| **Security** | `#/preferences/security` |
| **Tokens** | `#/preferences/tokens` |
| **Claude Code** | `#/preferences/claude-code` |
| **Language & theme** | `#/preferences/look` |

When your two-step verification isn't set up, **Security** shows **Off** next
to its name.

## Notifications

Here you choose, **project by project**, what you hear about. Projects are
grouped into **Pinned** and **Other projects**, and **Find** narrows the list.
Inside a project the alerts are grouped by area — **Pull requests**,
**Releases**, **Docs**, **Tasks**, **Members**, **Support**, **Servers**,
**Claude** — and each kind of alert has two switches:

- **App** — the alert reaches you in the app's notifications;
- **Phone** — it is also sent as a push notification to the Stubwise app on
  your phone. Turn on **App** first.

Some alerts are marked **Always for you**: when they concern you directly
(you did the merge, you opened the PR, the task is assigned to you, you were
mentioned, you follow the page…) they reach you whatever the switches say.
The project's menu can copy the settings of another project (**Same as another
project…**) or **Turn everything off** in it.

When you lose the right to see part of a project (its repositories, its docs,
all of its tasks), the alerts about it are shown as **Paused** and come back
if you get that access again.

A few things are **not set here**: security alerts always reach you,
decisions wait for you in **Home → Decide**, and Chat and Automations notify
you by their own rules.

The same settings are within reach elsewhere: the bell in a project's column
(**Alerts in …**, with **Turn everything off** and **All notification
settings**), the menu of a notification (**Don't alert me about this in …**),
and **Notification preferences** in the command palette. See
[Notifications](/docs/notifications/).

## Account

- **Profile** — your **Name** and photo (**Change photo**, **Remove photo**). A
  photo is a PNG, JPEG or WebP image of at most 512 KB.
- **Sign-in email** — **Change email…** sends a confirmation link to the new
  address; the email changes only when you open it, within 24 hours. If the
  instance can't send email, the page says so and an administrator can change
  it for you. Details in [The app](/docs/getting-started/the-app/).
- **Password** — **Change password** with the current password and the new one
  twice (at least 8 characters). Your other sessions are signed out — other
  browsers and computers, and the mobile app — while this one stays open;
  access tokens keep working. It asks you to confirm it's you (see below).
- **Followed projects** — how many projects you follow; they are the ones
  pinned in the rail. **Manage in All projects** takes you where you pin and
  unpin them.
- **Google mailboxes** — the Gmail and Calendar mailboxes Stubwise reads for
  you: **Connect a mailbox**, **Reconnect** one whose access was revoked on
  Google, turn **Proposals** on or off for each, or **Disconnect…** it. This
  needs Google to be set up on the instance. See
  [Mail and Calendar](/docs/app/mail-calendar/).

## Security

Your two-step verification: the **Authenticator app**, your **Passkeys**, your
**Backup codes**. Everything about it is in
[Two-step verification](/docs/app/two-factor/). The same page also has:

- **Macs that open the vault** — the Macs that open your vault with Touch ID;
  removing one doesn't sign it out. See [Vault](/docs/app/vault/);
- **Open sessions** — where you are signed in (browsers, the desktop app, the
  mobile app), with **Sign out** for each one except this device;
- **Security log** — what happened to your account: sign-ins, password and
  email changes, two-step verification changes, tokens created and revoked,
  vault events, and who did it when it wasn't you.

## Tokens

A **personal access token** lets a tool act as you — for example Claude Code
with the Stubwise plugin, or a script that calls the
[API](/docs/reference/api/). Treat it like a password.

**New token** asks for a **Name** and an optional **Expires** date (empty means
it never expires), then **Create token**. The token is shown **once**: copy it
now, it can't be seen again. Use it as `STUBWISE_TOKEN`.

The list shows, for each token, when it was created, when it expires and when
it was last used. **Revoke** stops it at once. Creating a token asks you to
confirm it's you.

A token can do what you can do, with your permissions, but it can never
confirm a sensitive action: a stolen token can't create more tokens, change
roles or invite people.

## Claude Code

The quickest way to use Stubwise from Claude Code. You need Claude Code
installed and Node.js 22 or later.

**Create the command** makes a token for you (named like `Claude Code · Nov 28`,
listed under **Tokens**) and shows one command to paste in Terminal on macOS
or Linux, or in PowerShell 7 or later on Windows. The command installs the
Stubwise plugin and saves the connection; it is shown once, like a token.
**Create a new command** makes another one, with a new token; the previous one
keeps working until you revoke its token.

The page also suggests what to ask Claude. See
[Claude Code for collaborators](/docs/getting-started/claude-code/) and
[Claude Code (MCP)](/docs/integrations/claude-code-mcp/).

## Language & theme

The **Language** of the interface (**English** or **Italiano**) and the
**Theme** (**System**, **Light**, **Dark**). Both apply at once and are kept
**on this computer** (in this browser, or in the desktop app): another
computer keeps its own choice. The same two controls are in the profile menu.

The interface language changes only what you see. The language Claude writes
in — comments, pull request reports, notifications — is the instance's
**Content language**, in **Administration → AI → Budget & language** (see
[Pipeline configuration](/docs/ai-pipeline/configuration/)).

## Confirming it's you

Some actions here ask for your second factor again if you haven't used it in
the last 10 minutes: changing your password or sign-in email, creating a
token or the Claude Code command, setting up the authenticator app again,
adding or removing a passkey, making new backup codes. A **Confirm it's you**
dialog asks for a code, then the action goes ahead. See
[Two-step verification](/docs/app/two-factor/#confirming-sensitive-actions).
