---
title: Home and Decide
description: "The Home is where you land: a column of blocks that opens with Decide (what waits for your decision) and My week, followed by the blocks you or your department chose."
---

The **Home** (`https://DOMAIN/#/home`) is where Stubwise opens: after login,
on first start, from an invitation, or on an empty address. It answers two
questions before anything else: **is someone waiting on me**, and **what do I
have this week**.

The Home is a single reading column made of **blocks**. Each block has a
title, a count and, where it makes sense, **Open** or **Show all N** on the
right. A block shows its first 5 items and then **Show N more**, which expands
it in place. If one block fails to load, it says so with **Retry** inside the
block; the others keep working.

The Home's column (left of the work area) lists **Home**, **My week**, the
saved filters you **pinned** (under **Pinned**), **All filters** and, if you
can plan other people's work in at least one project, **Planning** — see
[Planning and filters](/docs/app/planning/).

## Decide

**Decide** is always the first block and can't be hidden. It collects
everything that is waiting for **your** decision and lets you answer **on the
spot**, without opening the task. The oldest question comes first. When there
is nothing, it says **Nothing to decide**.

What can appear in it:

- **Decision requests from people.** Someone asked you to decide on a task
  (**Ask for a decision** in the task, see [Tasks](/docs/app/tasks/#decisions)).
  The row says who asks, the task code, the question and the options as
  buttons, plus **Other…** for an answer in your own words. Only the person
  asked can answer. While the question is open, the task shows as stalled
  («Waiting for *name*'s decision»); answering clears it.
- **Claude's questions and plans.** A question Claude stopped to ask while
  planning, and a plan waiting for approval (**Approve** or **Reject…**, with
  an optional instruction for Claude — with one Claude plans again, left
  empty the work stops; **Read the full plan** opens the session). A plan only reaches the Decide of people who can approve plans in
  that project (`plans.approve`). See [Claude](/docs/app/working-with-claude/).
- **Questions from the Chat** addressed to you: **Reply** opens the thread,
  **Ignore** removes the question. See [Chat](/docs/app/chat/).
- **Proposals from mail, meetings and the calendar** that you can see, with
  **Confirm**, **Already done**, **Pass to project** and **Ignore**. See
  [Mail and Calendar](/docs/app/mail-calendar/).
- **Looks done: close it?** — a task or a request that an email or a release
  says is done, with **Close** and **Keep open**. See
  [Closing what's done](/docs/app/closures/).
- **Automation steps** waiting for your approval, or for you to choose the
  project. See [Automations](/docs/app/automations/).
- **Pulse proposals** for an idle project (below).

New requests waiting to become tasks are not in Decide: they have their own
block, [New requests](#new-requests).

Answering is optimistic: the row closes at once and a toast offers **Undo**
for a few seconds before the answer is actually sent. If sending fails, the
row comes back and the toast says so. Items are **shared**: if a colleague
decides first, the row disappears from your Decide too, and if you were about
to answer the toast says «Already answered by *name*» (or «Already decided»,
«Already confirmed») — nothing is done twice.

### Pulse proposals

When a project has been idle for a while and the **Pulse** is on for it
(**Project → Settings → Automations**), Stubwise proposes up to a few backlog
items to restart from: «*CODE* has been idle for N days. Pick what to start.»
Each item shows its urgency and effort (out of 5); one may be marked
**Suggested**.

- Pick one and press **Start**: it creates a task from the item and starts
  Claude on it. The row says so before you press it: Claude writes a plan
  first, and **the plan always waits for approval** before any code changes —
  a pre-approval doesn't apply, because nobody has read a plan yet.
- **Not now** only dismisses this proposal. If the project is still idle, the
  pulse proposes again on its next round.
- A proposal that no longer applies (the item isn't open, or the project
  started moving again) says «This proposal is out of date: nothing was
  started.» If the monthly AI budget is used up, **Start** is off and says
  why.

Pulse proposals are decided **only here**. They reach you only if you can
start Claude's work in the project (`runs.start`); the notification you
receive just opens the Home. Accepting one is recorded in the project's
[decision log](/docs/app/overview/#decision-log).

## My week

**My week** always comes right after Decide (after New requests, when that
block is there), and is also a full page
(`https://DOMAIN/#/home?view=week`, **My week** in the column). It shows the
tasks **assigned to you and planned for a week**, by day.

- The header gives the week («W43 · Oct 19–23») with **Previous**, **This
  week** and **Next**; **Plan next week** jumps to the next one.
- **My load** is a bar in **sizes**, never in hours: what is still open and
  what is done, with «+N no estimate» for tasks without a size. After two
  weeks of planned work it is compared with **your usual week**.
- Columns: **This week** (tasks without a day) and Monday to Friday. Drag a
  task to give it a day — with the mouse, or from the keyboard (Space picks it
  up, arrows move it, Space drops it, Escape cancels, Enter opens it).
- A task that slipped from an earlier week carries **Slipped ×N** (see
  [Planning](/docs/app/planning/#slipping)).
- Past weeks are **read only**: you can open their tasks but not move them.

:::note[The day is yours alone]
The day you give a task is personal: nobody else sees it, not even in the
task. It belongs to that week and to you as assignee: if the task is moved to
another week, slips, closes or gets a new assignee, the day is dropped.
:::

Which week a task belongs to is decided in [Planning](/docs/app/planning/)
or in the task's **Week** field; My week only arranges your own days inside
it.

## New requests

**New requests** lists the requests waiting to become tasks, in the projects
where you can create tasks (`tickets.create`): **Turn into task** opens the
new-task dialog filled from the request. See [Requests](/docs/app/requests/).
In the default Home it comes right after Decide, before My week, unless your
department's Home already places it elsewhere; it shows only when there is
something in it.

## The other blocks

The rest of the Home comes from a catalogue. Some blocks appear only if they
make sense for you:

| Block | What it shows |
| --- | --- |
| **Upcoming** | Your meetings from now to the end of tomorrow (needs a connected Google account). |
| **Important email** | Important email you haven't opened yet (needs a connected Google account). |
| **My tasks** | Your open tasks in three tabs — **Assigned to me**, **Delegated**, **Following** — grouped Overdue, Today, This week, Later, No date. |
| **Claude's work for me** | What Claude is doing on your tasks: working, waiting for an answer or an approval, stopped. |
| **Stalled in my projects** | Stalled tasks in your projects, with the reason. |
| **New requests** | Requests waiting to become tasks (above). Only if you can create tasks somewhere. |
| **Closed on their own** | Tasks, requests and proposals that closed by themselves in the last 7 days, with **Reopen**. In the default Home; shows only when there is something. See [Closing what's done](/docs/app/closures/#closed-on-their-own-and-reopen). |
| **Upcoming milestones** | Milestones due in the next 4 weeks, with how many tasks are closed. |
| **Automations** | Automation runs that need you. Only if you can see at least one automation. |
| **Releases** | What there is to release and failed releases. Only if you can merge (`release.merge`) somewhere. |
| **Customers waiting** | Customers waiting for a reply, from the mail in your mailboxes. Only in your own Home. |
| **Saved filter** | Any saved filter you can open: its first rows and its count for you. |

A saved-filter block shows only the tasks **you** can see. If its author
deletes it or makes it private, the block says so and offers **Remove block**.

## Your Home and your department's Home

Every department has a **department Home**. If you never customized yours, you
see your departments' Homes merged (in the order of your first department,
without duplicates), plus the blocks that come with your permissions (for
example **Releases**). Decide and My week are always on top, with **New
requests** right after Decide when you can create tasks. A Home you
customized stays as you arranged it.

**Customize** puts the page in edit mode without leaving it:

- each block becomes a compact row you can drag (or move from the keyboard:
  Space, arrows, Space, Escape), and **Hide**; Decide and My week are
  **Always shown**;
- **Add block** opens the catalogue, with your saved filters listed apart;
- **Done** saves; **Reset to department Home** throws your arrangement away
  and goes back to the department's, including its future changes.

Once you have your own Home, changes to the department's Home no longer reach
you by themselves. When the department's Home gains new blocks, a line says
**Your department's Home has changed · See what's new**, listing the new blocks
with **Add** next to each.

People with `department.home.manage` in a department first choose, under
**Customize**, between **My Home** and **«Department» Home**. Editing the
department's Home changes it for everyone in that department who hasn't
customized their own.
