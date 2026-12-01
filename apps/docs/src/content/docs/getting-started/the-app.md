---
title: The app
description: The Stubwise app in the browser and on the Mac — first setup, invites, password resets, and how the rail, the columns, Claude, the command palette and notifications fit together.
---

Stubwise has one interface, available in two places:

- **in the browser**, at the root of your instance: `https://DOMAIN/`;
- as a **desktop app for macOS**, which shows the same screens and talks to
  the same instance.

Everything in this guide applies to both, unless a section says otherwise.

## Addresses

The app uses addresses with a `#`: `https://DOMAIN/#/home`,
`https://DOMAIN/#/p/ACQ/tasks?task=ACQ-7`,
`https://DOMAIN/#/preferences/security`. You can copy any of them from the
browser bar and share it: whoever opens it lands on the same page, if they are
allowed to see it.

Older links keep working. Anything under `https://DOMAIN/app/…` is redirected
to the same page at the root, and links from before the current app (cards,
push notifications, webhooks already sent) are redirected to the matching page
of the app, or to the Home when there is no exact match. The vault has a page
of its own at `https://DOMAIN/vault/` (see [Vault](/docs/app/vault/)).

## The desktop app (macOS)

The desktop app is a `.dmg` that whoever runs your instance builds and hands
out: there is no App Store listing and no automatic update — a new version
is a new `.dmg` to install over the old one. The app is **signed** with a
Developer ID and **notarized** by Apple, so macOS opens it like any other
app, without warnings about an unidentified developer. Only the signed app
can open the [vault](/docs/app/vault/#on-the-macos-app) with Touch ID; a
local, unsigned build opens it in the browser instead.

1. On first launch, **Connect to Stubwise** asks for the **Address** of your
   instance, the full `https://…` address you use in the browser.
2. **Sign in with your browser** opens your instance in the system browser.
   You sign in there, with your password and your two-step verification —
   passkeys included.
3. The browser asks **Allow Stubwise on "<device>" to sign in as <you>?**.
   Choose **Allow** only if you just started signing in from that Mac. The
   browser then reopens the app, already signed in.

If you take too long, or start again from the app, the old sign-in link stops
working: start again from the app. The app keeps its token in the macOS
Keychain. Some confirmations work differently on the Mac — see
[Two-step verification](/docs/app/two-factor/).

## First start: the admin account

On a brand-new instance every address leads to **Set up Stubwise**. The first
account created there is the instance's **full admin**: it can manage people,
roles, projects and settings. Enter your name, email and a password of at least
8 characters, then **Create the admin account**. Once the instance has its
first account, the setup page is gone for good and every address leads to
**Sign in to Stubwise**.

Signing in always takes two steps: your password, then a code from an
authenticator app. The first time, you set the app up right after the
password. See [Two-step verification](/docs/app/two-factor/).

## Inviting people

Invites are made from **Administration → People → Invite someone** (or with
**Invite someone** in the command palette), and need the `users.invite`
permission:

1. enter the **Email** of the person;
2. pick their **Instance role** and, under **Projects**, the projects they
   join with the role in each (you can offer only projects where you manage
   members); you can also add **Workspaces**;
3. **Create invite**. Stubwise shows the invite link **once**: copy it and
   send it yourself — Stubwise doesn't send invites by email.

The link has the form `https://DOMAIN/#/register/<token>` and **expires in 7
days**. The person who opens it sees who invited them, the projects and roles
they get, and the invited email (it can't be changed). They choose their name
and a password (at least 8 characters) and **Create account**.

An invite that has expired, was revoked or was already used says so on the
page and doesn't create an account. Pending invites are listed in
**Administration → People**; from an invite you can **Revoke invite**. The link
is never shown again: to send a new one, revoke the invite and make another.

Roles, members and what each permission allows are covered in
[Roles and members](/docs/admin/roles-and-members/).

## Passwords

**Change your own password** in **Preferences → Account → Password**: enter
the current one and the new one twice. Your other sessions — other browsers,
other Macs and the mobile app — are signed out; this one stays open. Personal
access tokens (Claude Code, scripts) keep working.

**A forgotten password** is reset by someone with the `users.manage`
permission. In **Administration → People**, they open the person and choose
**Reset password…** from the more-actions menu, then **Create link**:

- the link has the form `https://DOMAIN/#/reset-password/<token>` and is shown
  **once**: copy it and send it yourself;
- it **works once** and expires 24 hours after it is made (the dialog shows the
  exact time); making a new one stops the previous one;
- whoever opens it chooses a new password; using it **signs the account out
  everywhere** — browsers, desktop app and mobile app. Personal access tokens
  keep working: revoke them in **Preferences → Tokens** if the account may have
  been compromised;
- the person gets a security alert, and the reset is recorded in their
  **Security log**.

Nobody can create a reset link for their own account: for your own password
use **Preferences → Account**.

## Changing your sign-in email

In **Preferences → Account**, **Sign-in email → Change email…** sends a link to
the **new** address. Your email changes only when you open that link, within
24 hours; until then you keep signing in with the old one, and the page shows
the change as pending (you can **Cancel change**). The old address is told
about it. Sessions, tokens and two-step verification stay as they are.

This needs the instance to have outgoing email configured (`SMTP_URL`, see the
[configuration reference](/docs/reference/configuration/)). Without it, the page
says the change isn't available, and an administrator with `users.manage` can
change it from **Administration → People → (person) → Change email…**: that
change is immediate, and the person gets a security alert.

## The layout

Every page has the same three zones, left to right: the **rail**, a
**column**, and the page itself.

### The rail

The narrow bar on the left. From the top:

- the destinations that belong to **you**, across projects: **Home**,
  **Chat**, **Mail**, **Calendar**, **Drive**, **Vault** (only if you can see or
  create a credential), **Claude** and **Automations**. A dot on a destination
  means something there is waiting for you — a mention, a mail proposal to
  decide, an automation decision, an access to confirm;
- the **pinned projects**, one tile each, with their code. A tile shows when a
  project is waiting on you or Claude is working there. You pin a project from
  **All projects**; tiles that don't fit go into a "+N" tile;
- **All projects**;
- at the bottom, always visible: **Ask Claude**, **Notifications**, **Search
  and commands** and your profile.

The profile menu has the theme (**System**, **Light**, **Dark**), the
**Language**, **Preferences**, **Google account**, **Administration** (or
**People**, for whoever administers nothing: the same pages, read-only) and
**Sign out**.

### The column

The column shows what is inside the place you are in:

- in a **project** (`#/p/<CODE>/…`): the project code and name, whether it is
  internal or for a client, the project's alerts, and its sections — **Overview**,
  **Tasks**, **Planning**, **Requests**, **Docs**, **Drive**, **Chat**,
  **Automations**, **Releases**, **Support**, **Servers**, **Credentials** and
  **Settings**. A section appears only when the project uses it and you can
  see it; **Settings** is always there. See [Overview](/docs/app/overview/) and
  [Project settings](/docs/projects/settings/);
- in a **personal destination**: what belongs to it — for the Home, **Home**,
  **My week**, your pinned filters and **All filters**; for the Chat, your
  channels; for **Preferences**, its sections; and so on.

### The page

The page in the third zone is what the address says. Some things open
**beside** the page instead of replacing it: a task (`?task=ACQ-7`), a request,
a file, a pull request. Closing them brings you back to the page as you left
it.

## Ask Claude

**Ask Claude** at the bottom of the rail, or **⌘J** (Ctrl+J on other systems),
opens a panel on the right, above the page. The page underneath stays as it is
and keeps working.

The panel knows what you are looking at: a line at the top says **You're
looking at:** with the task, request or page, and Claude reads it **with your
permissions** when you send. **Don't use this page** removes it. Claude acts as
you: what it does in the panel, it does with your permissions, and you see
every action it takes. **Esc** or **⌘J** closes the panel without losing the
conversation or the text you hadn't sent. Conversations started here are
private and also appear in **Claude** (see [Claude](/docs/app/working-with-claude/)).

## Search and commands (⌘K)

**⌘K** (Ctrl+K), or **Search and commands** in the rail, opens the command
palette. Type to find **projects**, **tasks**, **requests**, **people**,
**channels** and **messages**, **pages**, **files**, **mail**, **automations**,
**releases** and more — what you find is only what you are allowed to see. You
can also type a code, such as `ACQ-7`, or a name.

The same box runs **commands**: **New task**, **New request**, **Go to Home**,
**Go to all projects**, **New conversation with Claude**, **Ask Claude…**,
**Invite someone**, **Notification preferences**, theme changes and others,
depending on what you can do. The results you open are kept under **Recent**,
for your account only; you can remove them one by one or **Clear all**.

## Notifications

The bell in the rail opens **Notifications**, with three tabs: **New**,
**Snoozed** and **Archived**. From a notification you can mark it read or
unread, **Snooze** it (1 hour, tomorrow, 3 days), **Archive** it and bring it
back. The menu of a notification can turn off alerts of that kind in its
project (**Don't alert me about this in …**).

Decisions — plans to approve, Claude's questions — are not notifications you
can switch off: they wait for you in **Home → Decide**. What you hear about,
project by project, is set in **Preferences → Notifications**. See
[Notifications](/docs/notifications/) and [Preferences](/docs/app/preferences/).

## Keyboard shortcuts

With ⌘ on the Mac and Ctrl elsewhere:

| Shortcut | What it does |
| --- | --- |
| ⌘K | Search and commands |
| ⌘J | Open or close the Claude panel |
| ⌘1 … ⌘9 | Open the pinned project in that position |
| ⌘⇧H | Go to the Home |
| ⌘N | New message in the Chat (in Mail: new email; in Calendar: new meeting; in Claude: new conversation) |
