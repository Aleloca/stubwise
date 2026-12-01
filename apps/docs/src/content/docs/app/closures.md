---
title: Closing what's done
description: "When an email or a release says a task, a request or a proposal is done: what Stubwise closes on its own, what it only suggests in Decide, the limits, and Reopen."
---

Work often finishes outside Stubwise: a customer writes «all sorted, thanks»,
a release ships the fix. Stubwise notices it and either **closes the item on
its own** or **asks you** with a card in Decide. Nothing is ever deleted: a
closure can always be undone with **Reopen**.

It applies to **tasks**, **requests** and mail **proposals** still waiting
for a decision.

## What closes on its own

An item closes on its own only when **all** of these hold:

- the email that says it's done is in the **same conversation** the item came
  from, in the **same mailbox** — an email from another thread, or the same
  text arriving in someone else's mailbox, never closes anything by itself;
- the analysis is **sure** the email says the work is done (not «almost»,
  not «we'll look at it»);
- the item is **free**: for a task, nobody is working on it — no Claude work
  running or on hold, no open question from Claude, no plan waiting for
  approval, no open pull request, not in a status of the «in progress»
  family, no open decision request; for a request, no refinement session or
  estimate running on it;
- the item has **never been reopened**. Once someone pressed **Reopen** on
  an item, Stubwise never closes it on its own again — only a person can.

Who sent the email doesn't matter: a customer saying «done» counts as much as
a colleague.

There are also two limits, so that one email can't sweep a project clean:
at most **2 items closed on their own per email**, and at most **2 per
conversation in 24 hours** (counting those reopened since). Beyond that, the
rest becomes a card.

A mail proposal that a later email in the same conversation resolves closes
on its own too: its card says **Resolved by an email in the thread: nothing
left to decide.** A proposal never becomes a «Looks done» card, because it is
already a card in front of its recipients.

## What Stubwise only suggests

Everything else is a card **Looks done: close it?** in
[Decide](/docs/app/home/#decide), with where it comes from (**From an
email**, **From a release**, **From the open items check**) and why: «*Name*
wrote that it is done», or «The release says it solves it».

- An email in the conversation that **seems** to say it's done, but not
  surely.
- An item that would close on its own but is **busy**, has been
  **reopened** before, or is over the limits above.
- **Releases always suggest, never close.** When a release's note says it
  solves a task or a request of the project, or a commit in the release
  names its code, you get a card.
- The **open items check**, a one-off pass an administrator can run on the
  items that were already open (see [Self-hosting](/docs/getting-started/self-hosting/#check-the-items-already-open)),
  only suggests, with its evidence (a commit, an email from another thread, a
  historical release note).

On the card:

- **Close** closes the item and records it in the project's
  [decision log](/docs/app/overview/#decision-log), with where it came from.
- **Keep open** leaves it as it is: **This source won't suggest it again.**
  A commit you kept open is not suggested again by the release that contains
  it either.

The card disappears on its own if the item closes, gets deleted or the email
or release behind it goes away. Closing needs the right to edit the item in
the project (`tickets.edit` for a task, `backlog.edit` for a request); without
it the card says **You can't close it in this project: someone who can edit
it decides.**

## Who hears about it

The card, and the notification **Closed automatically: *code* *title*…** for
what closed on its own, go to the people who can edit the item **and** are
involved in it: the assignee, a requester, or someone on the email (sender,
recipients, the mailbox's owner). When none of them can edit it, they go to
the project's leads. Nothing goes to an archived project. A proposal closed on
its own sends no notification: its recipients see the card change.

## Closed on their own, and Reopen

The Home block **Closed on their own** lists what closed by itself in the
last 7 days, with **Reopen**. It's part of the default Home and only shows
when there is something in it.

**Reopen** is also on the item itself, for as long as it stays closed: on
the task, on the request and on the proposal, whoever closed it and however
long ago. It puts the item back exactly as it was before — status, and for a
proposal its cards too. If someone changed the item after it closed, Stubwise
doesn't guess: it says so, and you reopen it by hand.

The task's activity tells the story: «closed on its own: an email in the
thread says it is done», «closed because release *code* solves it»,
«reopened: the closure was undone».

## Turning it off

On a self-hosted instance, `CLOSURES_AUTO=false` on the worker turns every
automatic closure into a card: nothing closes on its own, everything is
suggested (see [Configuration](/docs/reference/configuration/#automatic-closures-worker)).
