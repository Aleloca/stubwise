---
title: Task types and Claude's analysis
description: "Give a task type instructions for Claude, let Claude research the web and fill the task's fields as drafts with their sources, and confirm what you keep."
---

A **task type** groups the tasks of a project that share the same fields —
a «Market analysis» phase, a «Budget» step. Besides its fields, a type can
say what **Claude** does when you assign it a task of that type.

## Code or analysis

In **Project settings → Task types**, open **Claude** on a type:

- **Code** (the default): Claude plans and runs a fix on the project's
  repository and opens a pull request, as for any task.
- **Analysis**: no repository. Claude searches the public web and fills the
  type's fields as **drafts**, then moves the task to review.

For an analysis type you can also set:

- **Instructions for Claude**: what to look for, how many competitors, what
  to watch out for (up to 4000 characters).
- **Who reviews**: a person, or a project role (the first person with that
  role, by name). They must be able to edit the project's tasks, because they
  confirm the drafts. Left empty, the task goes back to whoever assigned
  Claude.

## What Claude writes

Assign Claude to a task of an analysis type — by hand, or from an automation
(**Update task** or **Create task** with Claude as the assignee). Claude:

1. searches the web and reads the pages it needs;
2. writes each field it can fill as a **draft**, never the confirmed value:
   - every value has at least one **source**, a link to the page it came
     from;
   - a number that can't be read from a page (monthly searches, a
     competitor's sales) is marked **estimate**, with Claude's reasoning;
   - people and companies are never filled by Claude: a person picks them;
3. leaves a comment with how many fields it filled, the estimates, and the
   sites it used (just their names, no links);
4. moves the task to review and assigns it to whoever reviews.

If the task was closed or given to someone else while Claude was working,
Claude only writes the drafts and the comment: the status and the assignee
stay as you left them.

## Confirming

Open the task's **Fields**: each draft shows its value, **estimate** if it
is one, the note, and the sources (the real domain of each link). **Confirm**
keeps a draft as the field's value; **Discard** throws it away. Editing a
field by hand replaces its draft.

You can close a task that still has drafts: Stubwise asks first, and the
drafts stay drafts.

## Good to know

- Web pages are **not trusted**: whatever a page says, Claude only fills the
  fields of the type and writes its comment. It can't reach internal
  addresses, and nothing it finds becomes final until a person confirms it.
- An analysis counts in the month's AI budget like any other work of
  Claude, and follows the same rules as a fix
  ([Cost budget](/docs/ai-pipeline/automation/#cost-budget)):
  - when the monthly budget is **already** used up, an automation still
    assigns the task to Claude but **queues nothing**: the automation's log
    says the work didn't start because the budget is over;
  - an analysis queued by an automation that finds the budget used up when
    it starts goes to **held**, with a comment and a «budget exceeded»
    notification. It does **not** restart on its own: start it again by
    hand, as for a fix held for budget.
- To run it again after changing the task, assign Claude again: the new
  drafts replace the old ones, the confirmed values stay.
