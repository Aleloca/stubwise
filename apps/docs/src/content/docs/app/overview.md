---
title: Project overview
description: "Where a project stands in ten seconds: the pulse line, stalled tasks with their real reason, milestones, the weekly brief, the timeline and the decision log — plus All projects and archived projects."
---

Every project opens on its **Overview** (`https://DOMAIN/#/p/ACQ/overview`).
It is written for whoever opens a project they haven't looked at in two weeks
— a lead, someone following a client job, a developer passing by — and reads
top to bottom in the order of three questions: **where it stands**, **what is
open**, **what is stuck and why**. Every number is a link to the task list
with that filter applied.

## The pulse line

Under the title, one line in plain words sums up the project right now, for
example «Waiting on you · Claude working · 3 stalled · next: Launch · Nov 14».
When nothing needs anyone: «Nothing waiting, nothing stalled». The same line
appears next to the project in **All projects**.

## Stalled

The section exists only when something is stalled. Each stalled task shows
how many days it has been stuck and **the real reason**, not a generic «no
activity»:

- «Waiting for *name*'s decision» — a decision request is open on it;
- «Claude asked a question»;
- «Blocked by *CODE*» — a linked task blocks it;
- «Nobody assigned»;
- «Nobody has touched it for N days»;
- a reason someone wrote by hand with **Mark as stalled**, with its note.

The idle thresholds (how many days without activity make an in-progress task,
or a to-do task planned for a past week, stalled) are set per project in
**Project → Settings → Statuses**, under «When a task counts as stalled». The
first 5 are listed; **Show all N** opens Tasks filtered on stalled tasks.

## Where it stands

- **Open milestones**, each with its due date and a progress bar: the share of
  the **estimated work** closed (sizes of closed tasks over all sizes), plus
  «N without estimate» for tasks that have no size.
- **Closed in the last 2 weeks**, as a link to the list.
- The latest **weekly brief** (below).

### Milestones

A milestone is a name, an optional due date and description, open or closed.
**Manage milestones** opens the list where people who can edit tasks in the
project (`tickets.edit`) add, edit, close, reopen and delete them. Closing a
milestone keeps its tasks; deleting it keeps them too, without a milestone.

A task is put in a milestone from its **Milestone** field (or for many tasks
at once from the selection bar, see [Tasks](/docs/app/tasks/)). Milestones
also appear as vertical lines on the task **Timeline**, as a grouping and a
filter in Tasks and Planning, and in the Home block **Upcoming milestones**.

## What's open

Open tasks **by status** (to do, in progress) and **by person**, each count a
link to the filtered list.

## The weekly brief

Once a week Stubwise writes a **brief** for each project that has it turned
on: where the project stands, written for people who don't read code. It is
written by Claude from the week's tasks, decisions and reports, and it is
always labelled **Generated text** — check it before quoting it.

- It is **off by default**. Someone with `project.settings.manage` turns on
  **Weekly brief** in **Project → Settings → Automations**. Turning it off
  stops new ones; briefs already written stay readable. While it's off the
  Overview says «The weekly brief is off for *CODE*».
- **Read the brief** opens it in a side panel with its period and **Copy as
  text**, which copies the markdown to paste into an email or a document.
- Each brief has its own address, `…/overview?brief=<id>`: an older brief says
  «Brief of *date* · not the latest» with **Open the latest**. Briefs also
  appear on the timeline.
- Before the first one: «No brief yet · The first one arrives on Monday».

The schedule is the same for the whole instance: Monday at 9:00 by default,
set by whoever runs it with `BRIEF_WEEKDAY` and `BRIEF_SEND_HOUR` (see the
[configuration reference](/docs/reference/configuration/)); the period covered
follows the day. On an instance without a usable AI provider the brief is
still created, without text, and says so.

From Claude Code, `get_project_brief` returns the latest brief — see
[Claude Code (MCP)](/docs/integrations/claude-code-mcp/).

## Timeline

Everything that happened in the project, week by week (Upcoming, This week,
Last week, Week of…), three weeks at a time with **Show earlier**. The
**Type** filter narrows it to **Tasks**, **Milestones**, **Decisions**,
**Weekly briefs**, **Daily reports** or **Pull requests**. Entries include
tasks opened, closed and deleted, milestones due, decisions recorded, briefs,
daily reports, and pull requests opened, merged or closed unmerged.

## Decision log

The decision log answers «why is it like this?» and «didn't we already decide
against that?». It is **fact**, not narrative: **no AI writes or summarizes a
decision**. Every automatic entry is composed from a fixed template filled
with data already recorded, which is what lets you quote it without checking
again — unlike the brief.

Each entry says where it came from:

- **Answer to Claude's question** — someone answered a question Claude asked
  while planning;
- **Plan review** — a plan was approved, rejected with instructions, or
  rejected without instructions (which stops the work);
- **Proposal accepted** — someone started a [pulse proposal](/docs/app/home/#pulse-proposals);
- **Confirmed from email** — a mail proposal was confirmed;
- **Recorded by hand** — a decision taken elsewhere: a call, a meeting.

**Record a decision** (with `decisions.record` in the project) asks for a
title, the decision, an optional context and task, and optionally the earlier
decision it changes. It is recorded with your name («*name* via Claude Code»
when it comes from there). Its author, or someone with `project.settings.manage`,
can later mark a decision as superseded by another. Superseding never deletes:
the old entry stays, marked **Superseded by «…»**.

From Claude Code, `list_decisions` returns the log, so a proposal can be
checked against what the team has already decided.

## All projects

**All projects** (`https://DOMAIN/#/projects`, in the rail) lists the projects
you can see. Projects waiting on you come first (**Waiting on you**), then the
rest alphabetically (**All projects**). Each row has the code, the name, the
client and the pulse line, and a pin: pinned projects stay in the rail.

- Filters: text (code, name or client), **Type** (Internal or Client work),
  **Department** (projects with open tasks of that department), **Client**,
  **Pinned**.
- Tabs: **Projects**; **Stalled**, the stalled tasks of every project;
  **Activity**, what happened day by day — tasks opened and closed,
  decisions, briefs, pull requests; **Archived**, when there are archived
  projects you can see.
- In **Activity**, people with `people.activity.view` also get **By person**:
  the review of a day, person by person (tasks closed and moved, comments,
  decisions, requests, commits), with each project's **daily report** of the
  commits. A daily report is written every night when **Daily report** is on
  in **Project → Settings → Automations**; when it's missing, people who manage
  the project's settings can generate it by hand.
- **New project** (with `projects.create`) asks for a name, a code (2 to 4
  capital letters, proposed from the name, never reused), a type, a client and
  a template that sets the starting statuses and modules. You become its
  project lead, and you land on its Overview. The project's ingestion key is
  shown once, right then.

Workspaces, which group projects and people, are described in
[Workspaces](/docs/projects/workspaces/).

## Archived projects

An archived project is over: it disappears from the rail and the Home, and can
still be read. It is archived from **Project → Settings → Archive** (see
[Project settings](/docs/projects/settings/)). The **Archived** tab of All
projects lists them; each opens a read-only page at
`https://DOMAIN/#/archived/ACQ` with a summary, its members, what it contains,
and what comes back when it's reopened.

- **Reopen** needs `project.settings.manage` in the project. The project comes
  back in the rail, All projects, ⌘K and the Home of its members, with its
  settings as they were; automations restart from new events only.
- **Delete for good…** is for full admins only, asks you to type the code
  (and to confirm it's you), and can't be undone. Its repositories and servers stay, without a project.
