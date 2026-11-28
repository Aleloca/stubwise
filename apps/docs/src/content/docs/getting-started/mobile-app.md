---
title: Mobile app
description: Installing the iOS/Android app, logging in, notifications, and what you can do from your phone.
---

:::caution[The current mobile app no longer works]
The mobile app described on this page can no longer sign in to an instance
on the current version of Stubwise: its sign-in route was removed together
with the previous web app. The mobile app is going to be rebuilt on the new
Stubwise app. Until then, use [the app in the browser or on the
Mac](/docs/getting-started/the-app/).
:::

Stubwise has an official mobile app for iOS and Android, alongside [the app in
the browser and on the Mac](/docs/getting-started/the-app/). It talks to the same instance and the
same account — think of it as a lighter, notification-first way in, not a
separate product.

## Installing

The app is v1 and internally distributed — there's no public App Store or
Play Store listing yet:

- **iOS**: you need a **TestFlight** invite from an administrator. Accept it,
  install the TestFlight app if you don't have it, then install Stubwise from
  there.
- **Android**: either a **Play internal testing** invite (same idea as
  TestFlight — accept it, install from Play), or a direct **APK** link an
  administrator shares with you. Installing an APK directly requires allowing
  installs from outside the Play Store on your device.

## Logging in

On first open, the app asks for three things:

- **Instance URL** — the domain of your organization's Stubwise (e.g.
  `stubwise.example.com`);
- **Email**;
- **Password**.

This is the exact same account you already use in the browser. Logging in
registers this device with a dedicated access token (not the cookie the
browser uses), named `Mobile · <device name>`. It shows up as a session in
**Preferences → Security → Open sessions**, where you can sign it out if you
lost the phone. Logging out from the app revokes that same token.

## Notifications

Right after login, onboarding asks you to follow a few projects and to turn
on notifications. Turning them on is what actually matters: the real consent
for push is the **system permission prompt**, not a setting inside the app —
without it, no token is ever created and the channel stays silent by
construction, no matter what you do afterwards in Settings. If you skip it,
you can still open the app and check the inbox yourself; you just won't be
notified.

Once enabled, push notifications cover the same events your [inbox already
tracks](/docs/notifications/) — a question the AI
needs answered, a plan waiting for approval, a PR that's ready, a failed fix,
a proposal from an idle project's pulse, and more. Some arrive with quick
actions right on the notification (approve, run with the recommended option,
retry) that resolve the decision without opening the app; anything that needs
free text opens the app to answer.

You can turn push back off later from **Settings → Notifications** inside the
app. Which alerts reach your phone is also set per project in
**Preferences → Notifications** (the **Phone** switches) in the browser or desktop app. Revoking
the OS-level notification permission from your phone's system settings has
the same effect: no permission, no token, no push.

## What you can do from the app

- **Inbox** — the decisions that need you: questions, plan approvals, ready
  PRs, failed jobs, backlog proposals, read and answered from your phone.
- **Projects** — the projects you follow, each with a plain-language summary
  of what's going on (jobs running, PRs waiting, backlog ready) rather than
  raw logs; tapping one opens its current job with a timeline told in words.
  A ticket with an open pull request has a **Pull requests** section: each PR
  with the line that says where its [correction
  loop](/docs/ai-pipeline/automation/) is, **Open the PR →**, and **Request changes**, which opens a panel
  with an optional **Note for the agent** and **Start correction**. When a
  correction is on hold and you're allowed to resume it, **Resume correction**
  appears next to it — and the ticket's **Start the work** and **Resume from
  instructions** don't, so you can't start a new fix by mistake. Held for the budget, only a maintainer
  can resume it: an operator reads *ask a maintainer to resume it* instead.
  Without network both buttons are off.
- **Backlog** — browse each project's backlog, tap **Continue** on an item
  that's ready to restart, capture a new idea as a quick note, or start a
  [refinement session](/docs/app/requests/) on one to
  refine it.
- **Docs** — browse a project's [documentation](/docs/app/docs/), or ask it a question
  directly. The search field here filters **that** documentation; to search
  everything, use the header search below.
- **Agents** — what the agents are working on right now and what finished in
  the last 14 days, filterable by project and outcome. Tap one to watch the
  [session](/docs/ai-pipeline/agent-sessions/) live or replay it, answer the
  agent's questions with the same buttons as the inbox and, if you are a
  maintainer, write to it while it runs. Tapping the push for an agent's
  question opens the session at the question; if the instance has no
  sessions (an older server) it opens the question card instead, and the tab
  says *Agent sessions are not available on this instance*. Sessions are
  never saved on the phone: they contain email text and tool output, so they
  are fetched again each time — and a message you write to the agent is not
  saved either, even while it waits for the network. The stream pauses when
  you leave the screen or put the app in the background (not for a glance at
  the notification centre) and picks up where it stopped.
- **Mail and calendar** — not a tab: open them from **Settings** (your
  profile). Conversations, the whole exchange, and the calendar work as
  described in [Mail and Calendar](/docs/app/mail-calendar/).
- **Settings** — the push and followed-projects controls above, the instance
  you're connected to, your **interface language** (English/Italian), and log
  out.

### Search, from anywhere

The **Search** button sits in the header of every screen, next to your avatar
— it is not a sixth tab, because it is something you *do*, not a place you go.
It searches tickets, projects, documentation and your
[mail](/docs/app/mail-calendar/), and
takes you straight to what you pick: the ticket, the project, the page, or the
conversation with the matching message marked inside it.

Repositories are not among the results: there is no repository screen in the
mobile app, so a result would be a row that goes nowhere.
