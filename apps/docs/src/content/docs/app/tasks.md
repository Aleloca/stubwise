---
title: Tasks
description: "A project's tasks as a list, a board or a timeline; the task panel with its fields, decisions, Claude's work, links and activity; statuses per project; creating and deleting tasks."
---

**Tasks** (`https://DOMAIN/#/p/ACQ/tasks`) is where a project's work lives.
Every task has a code — the project code and a number, like `ACQ-42` — that is
always shown next to its title and is never reused, not even after the task
is deleted.

## The task page

One page, three views of the same filtered set of tasks. The header — title,
views, filters — stays put when you switch; only the body changes. The view,
grouping and filters are in the address, so a link opens exactly what you see.

- **List**: one row per task — code, title, status, assignee, size, due date,
  and the stalled mark. Click a column to sort. Status and assignee can be
  changed straight from the row.
- **Board**: one column per status, cards you drag between columns (with the
  mouse, or Space / arrows / Space / Escape from the keyboard; Enter opens).
  **Lanes** split the board by assignee or department. A closed column shows
  the latest tasks and **Show older**. Without `tickets.edit` the board is
  read-only.
- **Timeline**: weeks across, today as a thin line, milestones as vertical
  lines. A task is a bar from its planned week to its due date, or a point
  when it has only one of the two; tasks with neither are listed under **No
  dates**.

**Group** (List and Timeline) groups by **Status**, **Assignee**,
**Department**, **Milestone** or **Planned week**, or **None**.

### Filters

The filter bar adds criteria as chips: **Status** (by family, or the exact
statuses of one project), **Assignee**, **Department**, **Size**,
**Milestone**, **Stalled**, **Period** (created, closed, planned week or due,
with presets like *Last 7 days* or *Next week*), **Type** and **Priority**,
plus a search on code or title. **Clear filters** removes them all.

**Save as filter** keeps the current filters, view and grouping as a saved
filter you can pin, share and put on your Home — see
[Planning and filters](/docs/app/planning/#saved-filters).

### Selecting several tasks

⌘/Ctrl+click or Shift+click selects tasks without opening them. With at least
one selected, a bar at the bottom changes **Status**, **Assignee**, **Week**,
**Milestone** or **Size** for all of them at once (with `tickets.edit`). On a
page that spans projects, these changes need tasks of a single project.

### Keyboard

**J** and **K** move to the next and previous task, also with the panel open;
**Escape** closes the panel; **⌘/Ctrl+C** on a task copies its code.

## The task panel

Clicking a task opens its panel, beside the list on a wide window and over it
on a narrow one. The panel is the `?task=` part of the address, and it works
on **any** page: `https://DOMAIN/#/p/ACQ/tasks?task=ACQ-42`, but also from the
Home, a filter or Planning. A task you can't see answers «This task doesn't
exist or you can't see it», exactly like a code that never existed.

From top to bottom:

- **The header**: code (click to copy), title, **Follow** / **Following**, the
  «⋯» menu, and the fields.
- **Stalled**, when the task is stuck, with its reason. With `tickets.edit`
  you can also **Mark as stalled** by hand with a reason and a note
  («Waiting on the client»), and later **Not stalled anymore**.
- **Decisions** (below).
- **Description**, in Markdown; and, when the task has them, Claude's
  **Design** and **Plan**.
- **Technical details**, for tasks that arrived from an SDK, the API, a
  webhook or the widget: what was sent, as it arrived.
- **Claude** (below).
- **Origin request**, **Linked tasks** and **Attachments**.
- **Activity**: comments and the history of the task.

### Fields

| Field | Notes |
| --- | --- |
| **Status** | One of the project's statuses (see [Statuses](#statuses)). |
| **Assignee** | A person, or Claude where Claude is a member of the project. |
| **Department** | Which department the work belongs to. |
| **Size** | XS, S, M, L, XL — the estimate used for every load bar. No size means «No estimate». |
| **Due** | A date; past it the task shows as overdue. |
| **Week** | The planned week (see [Planning](/docs/app/planning/)). A week that is over can't be chosen. |
| **Milestone** | One of the project's milestones (see [Milestones](/docs/app/overview/#milestones)). |
| **Type** | Feature, Bug or Activity. |
| **Priority** | Low, Medium, High, Urgent. |
| **Labels** | Free labels; **New label** creates one. |

Where the task came from (**Source**: manual, SDK, API, webhook, widget,
email, automation, server) is shown too, with how many times it was reported
when the same error arrived more than once.

Without `tickets.edit` the fields are shown as plain text. Every change is
recorded in the activity.

### Decisions

**Ask for a decision** (with `tickets.comment`) asks one person to decide
something on this task: who decides (a member of the project), the question,
and optionally a few options — they can always answer in their own words. The
question reaches their [Decide](/docs/app/home/#decide), and the task stays
stalled («Waiting for *name*'s decision») until they answer. Only the person
asked can answer; only whoever asked can **Withdraw** it. A person can have
only one open question per task. Closed decisions stay listed with the answer.

### Links

**Linked tasks** connects tasks with a type: **Blocks**, **Blocked by**,
**Related**, **Parent**, **Child**. A task blocked by an open one shows as
stalled («Blocked by *CODE*»). Removing a link removes it from both tasks.
**Origin request** points to the request the task was made from, if any (see
[Requests](/docs/app/requests/)).

### Comments and history

**Activity** mixes the comments with the task's history (status, assignee,
week, milestone and other changes, decisions, stalled marks).

- Comments are Markdown; ⌘/Ctrl+Enter sends. You can **Reply** to a comment,
  and edit your own («edited» shows on it).
- **Delete** removes the text of a comment for everyone: what remains is
  «Comment deleted · by *name*». You can delete your own comments; people who
  moderate the project (`tickets.moderate`) can delete other people's. Nobody
  edits someone else's words, and comments written by Claude or by Stubwise
  can't be edited or deleted. If a comment was also the reason given when a
  plan was rejected, the decision log keeps that text.
- **Follow** a task to be notified of its activity. Followers are only
  notified while they can see the task. Assigning a task makes the assignee a
  follower, if they can see it.

## Claude on a task

The **Claude** section is the operational summary of Claude's work on this
task; the full conversation is in the session (**Open session**, or **Follow
here** to follow it inside the panel). What it shows depends on the state,
and there is always at most one main action:

- **Assign to Claude** (with `tickets.edit`, where Claude is a member of the
  project) only assigns: starting is a separate **Start**, for people with
  `runs.start`.
- While Claude plans, a **question** or a **plan** can appear right in the
  section, and you can answer or decide there — it's the same question or plan
  as in the session and in Decide, so answering in one place closes it
  everywhere.
- Once a pull request is open: the PR, its review and the corrections, with
  **Request changes** (`corrections.request`). A stopped correction offers
  **Resume correction**; a failed or stopped run offers **Relaunch with
  instructions** (`runs.start`). **Cancel the work** closes Claude's work on
  the task.
- **Work story** lists, oldest first, only what the data proves: run started,
  plan written, approved or rejected, questions and answers, PRs opened and
  merged, corrections.

The details — sessions, plans, questions, corrections, budgets — are in
[Claude](/docs/app/working-with-claude/) and in
[How the AI pipeline works](/docs/ai-pipeline/how-it-works/).

### The two rules that never move

Two decisions stay with specific people on every task. They follow the
permission in the task's project, computed by the server, not a role name:

- **Approving a plan needs `plans.approve`.** Anyone with `runs.start` can
  start Claude, read the plan and answer its questions, but when someone
  without `plans.approve` starts a run, it always stops at the plan and waits
  — the section says «Waiting for someone who can approve plans in *CODE*».
  Only someone with `plans.approve` can approve or reject it (here, in the
  session, or in Decide). Rejecting with instructions sends Claude back to
  planning; rejecting with the field left empty stops the work. They can also **Approve the plan in advance** from
  the section's «⋯» menu, so that the next run goes on without stopping; this
  applies only to the exact plan they read — if the plan changes, the next run
  waits again — and **Revoke the advance approval** undoes it. A run started
  from a pulse proposal always waits for approval.
- **Merging needs `release.merge`.** Stubwise opens pull requests; merging one
  is done only from [Releases](/docs/app/releases/), by someone with
  `release.merge` in the project, and it's the only release action there is:
  Stubwise never deploys.

### Design and plan

When Claude (or someone, from Claude Code) wrote a **Design** or a **Plan** for
the task, they appear as sections of their own. While a design is there, it
takes the place of the description; **Remove design…** brings the original
description back. **Remove plan…** throws the plan away: the next run writes a
new one, and that plan goes to approval again.

## New task

**New task** on the Tasks page, or **New task** from ⌘K anywhere, opens the
dialog: **Title**, **Project** (when you're not inside one), **Department**,
**Description** (Markdown), **Assignee**, **Status**, **Size**, **Week** and
**Milestone**. You need `tickets.create` in the project; a project where you
can't create tasks says «Only people who can create tasks in *project* can add
one». After **Create task** the panel of the new task opens.

Tasks also arrive from [requests](/docs/app/requests/) (**Turn into task**),
from mail proposals, from automations, from the SDK, the API, the inbound
webhook and the widget.

## Statuses

Each project has **its own statuses**, in order, and each belongs to one of
three families: **To do**, **In progress**, **Closed**. Inside a project you
see the exact statuses; pages that span several projects (a saved filter over
many projects, the Home) group by family. A new project starts with the
statuses of the template chosen when it was created.

Statuses are edited in **Project → Settings → Statuses** (see
[Project settings](/docs/projects/settings/)): rename, reorder, change family,
add, delete. Every family needs at least one status, and deleting a status
that has tasks asks where to move them. The same page sets when a task counts
as stalled.

Claude's pipeline, the mobile app and the MCP tools still speak of a task's
status in the old terms (open, in progress, in review, done, closed): those
are derived from the project's statuses, never stored apart, so they can't
disagree with what you see.

## Deleting a task

**Delete task…** is at the bottom of the task's «⋯» menu. Deleting is real —
it is not an archive, and it **can't be undone**.

- **Who**: the task's author, if they can edit tasks in the project
  (`tickets.edit`), or anyone who moderates the project (`tickets.moderate`).
  Others see the item greyed out with the reason and **Who?**.
- **Not while something runs on it**: while Claude is working on it, a pull
  request or a correction is open, or it's the open fix of a server or a
  release, the dialog says what blocks it and the button is off until it
  finishes.
- **What goes with it**: its comments, attachments and history, and Claude's
  work on it (sessions, plan, questions). The AI usage and the decision log
  stay.
- **What stays**: its child tasks (without a parent), the request it came from
  (which then says the task was deleted and becomes read-only), its milestone
  (without it in the counts), notifications and automation runs that named it.
  Its links to other tasks are removed on both sides.
- **The code is never reused**: after `MKX-31` is deleted, the next task is
  `MKX-32`. Anywhere else, a deleted task looks like a code that never
  existed.
