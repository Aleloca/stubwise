---
title: Planning and filters
description: "Planning puts open tasks on people and weeks, with each person's load in sizes; tasks that aren't closed slip to the current week. Saved filters keep a task view to reopen, share, pin and put on the Home."
---

Stubwise plans in **weeks**, not in hours or points. A task can have a
**planned week** — always a Monday-to-Friday week, written «W43 · Oct 19–23» —
and an assignee; how much someone has on their plate is shown in **sizes**
(XS to XL), as a bar without numbers, with «+N no estimate» for tasks nobody
sized. There is no fixed capacity: whoever plans judges.

The week is decided in three places: the task's **Week** field, the selection
bar of Tasks, and Planning. Inside the week, each person arranges their own
days in [My week](/docs/app/home/#my-week).

## Planning

Planning exists in two forms:

- **In a project**: **Project → Planning** (`https://DOMAIN/#/p/ACQ/planning`).
  The rows are the project's members, Claude last.
- **Across projects**: **Planning** in the Home's column
  (`https://DOMAIN/#/planning`), shown to people who can plan others' tasks
  (`planning.others`) in at least one project. You pick a **Department** at the
  top; the rows are its people, and the tasks come from every project you can
  see.

On the left, **To plan** lists the open tasks without a week or a person, and
the ones that slipped (with **Slipped ×N**), grouped by department, by
milestone or not at all, with the usual filters. When it's empty: «Everything
open is planned».

On the right, a grid of **people × weeks**, from the current week on (one,
two or three weeks depending on the window, with **Previous**, **This week**,
**Next** and **Later**). Each cell shows the person's load for that week and
the tasks in it. Next to each person: how many tasks are open here, how many
everywhere, and how many slipped. The load counts **all projects**, because
people work on several: the bar shows this project and other projects as two
parts.

### Moving tasks

- Drag a task from **To plan** onto a cell: it is assigned to that person
  **and** planned for that week. While you drag, the person's load bar shows
  the result before you drop.
- Drag between cells to move a task to another person or week.
- Drag a task back onto **To plan** to remove its week (the person stays).
- From the keyboard, **P** on a task opens a menu: person, then week, or
  **Back to To plan (keep the person)**.

Every move is applied at once, with a toast and **Undo**; if the server
refuses it, the task goes back and the toast says why.

### Who can move what

- With `planning.others` in the project (project leads and full admins by
  default) you plan anyone's tasks.
- Without it, you plan **your own** tasks — and an unassigned one, which you
  take, if you can edit tasks (`tickets.edit`). Other people's rows are read
  only («You can only plan your own tasks here»).
- Planning a task for **Claude** needs someone who can start Claude's work in
  the project (`runs.start`).
- A task only goes to a member of its project, closed tasks aren't planned,
  and **a week that is over can't be chosen** — anywhere, not just here.
- Across projects, the permission is checked task by task: tasks of a project
  where you can't plan are read only.

## Slipping

A task that isn't closed by the end of its planned week **slips**: from the
following Monday it is read in the current week, and it carries **Slipped ×N**
— how many weeks it has slipped in total. Nothing rewrites the task to do
this: the slip is computed when the task is read, so it's always up to date.

- Planning the task again doesn't lose the count and doesn't double it:
  **Slipped ×N** never goes back to zero.
- A task closed during its week never slipped. A task that is **reopened**
  starts slipping again from its planned week, counting the time it was
  closed.
- The current week follows the instance's time zone, Europe/Rome, for
  everyone.

This is also why a past week can't be chosen: planning into it would inflate
the slip count, which is a number people read.

## Saved filters

A **saved filter** is a task view you keep: its filters, its view (List,
Board, Timeline) and its grouping. It opens as a task page of its own at
`https://DOMAIN/#/filters/<id>`, with the filter's name as title.

- **Save as filter**, on a project's Tasks page, saves the current view. A
  filter saved there is limited to that project. On a filter's own page the
  filter bar also has **Project**, so a filter can span several projects;
  there, the board groups by family (To do, In progress, Closed) and you can
  group by **Project**.
- **Who can open it**: **Private** (only you) or **Public** (everyone).
  **A filter never shows more than you can see**: each person finds only the
  tasks they can already see, and every count is the viewer's. A public filter
  can be empty for you and full for its author.
- **Pin to column** puts it in the Home's column, under **Pinned**; **Add to
  Home** adds it as a block to your Home.
- **Edit** renames it, changes who can open it, and can save the current
  filters, view and grouping in it. **Edit** and **Delete** are for its author
  (and full admins). Deleting a public filter removes it for everyone, from
  every column and Home where it was pinned; the tasks stay as they are.
- **All filters** (in the Home's column, `https://DOMAIN/#/filters`) lists
  **Mine** and **Public**, with author, visibility, view and how many tasks
  each shows you.
- You can have up to 200 saved filters. A filter that names someone you can't
  see can't be saved until you take them out of the assignees.
