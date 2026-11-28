---
title: Claude
description: "The Claude destination and panel: conversations, what Claude does on its own and what it asks first, Undo, drafts, suggestions, and Claude's live work sessions."
---

Claude is in the app in two places that are the same thing: the **Claude**
destination in the rail (`https://DOMAIN/#/claude`) and the **Claude panel**
you open from any page. In both you talk to Claude about your work, and Claude
can act for you. The destination also shows Claude's **work sessions**: what
it is doing right now on tasks, requests, pull requests and Docs.

Claude always works **as you**: it reads Stubwise with your permissions, and
it can only do what you could do yourself.

## The Claude destination

The column has **New conversation** and these views:

| View | What's in it |
| --- | --- |
| **Working now** | What Claude is doing right now in the projects you can see. A dot means a session is waiting on you. |
| **Mine** | Your conversations. Only you can read them unless you make one public. A filter shows the archived ones. |
| **Public** | Conversations people chose to share. Shown to people with `claude.public.view` (the User preset has it). |
| **Finished** | Sessions that ended in the last 14 days (**Show older** for the rest). |
| **Recent** | Your latest conversations, one click away. |

The lists filter by **Project** and **Type** (and **Outcome** in Finished).
Each row says what kind of work it is — **Conversation**, **Task run**,
**Refine**, **PR review**, **Docs**, **Brief**, **Daily report**, **Mail**,
**Intake**, **Server analysis** — its project, its status (**Working**,
**Waiting on you**, **Waiting for an answer**, **Waiting for approval**,
**Paused**, or the outcome **Done**, **Failed**, **Timed out**, **Stopped**)
and what Claude is doing at this moment.

Opening a row goes to `#/claude/<id>`. A session tied to a task or a request
shows that object at the side, with **Open task** or **Open request**.

## Conversations

`#/claude` opens on a new conversation: write your question, or pick one of
the suggestions (*What should I do today?*, *Where do my projects stand?*,
*Explain ACQ-12*, …). You can also start one from **⌘K → New conversation with
Claude**, or with **N** on the Claude destination.

In the message box:

- **/** lists commands (*Where the projects stand*, *What you have to do today*,
  *Explain a task or a request*, *How something works in a project, from its
  Docs*, *Plan your next week*, *Create a task*, *Open a request*, *Start
  Claude's work on a task or a request*);
- **#** cites an object (a task, a request, a page…);
- **@** mentions a person;
- **Stop** interrupts Claude while it answers (**⌘.**).

From a conversation's page: **Rename**, **Archive** (it leaves Mine and Recent,
with **Restore**) and **Delete**. Conversations inactive for **14 days** are
deleted.

### Public conversations

**Make public** shows which projects Claude read or changed in the
conversation and asks you to confirm (**Make public, I'm responsible**): anyone
who can see public conversations will read it, including what Claude found.
People who can't see one of those projects read the text, but its codes don't
open for them. **Make private** takes it back.

A conversation **can't be made public** if Claude read your email or calendar,
a private channel or a direct message, or a general automation: what it read
there stays yours. If, after you made it public, Claude uses a project you
hadn't shared, the new messages stay private until you **Review and share**.

Writing in someone else's public conversation starts **your own private
conversation**, which continues from it; Claude then acts as you.

## The Claude panel

Press **⌘J** (Ctrl+J), click **Ask Claude** at the bottom of the rail, or use
**⌘K → Ask Claude…** from any page. The panel opens on the right, over the
page, and the page stays usable underneath. **Esc** or ⌘J closes it without
losing anything: the conversation and any text you hadn't sent are still there
when you reopen it.

The panel knows what you're looking at: a chip says **You're looking at:**
ACQ-14 · task (or a request, a pull request, a release, an automation, an
email, a settings page…). Claude reads it with your permissions when you send;
**Don't use this page** removes it. The empty panel suggests questions about
what's on screen (*Summarize ACQ-14*, *What's stalled in ACQ?*, …).

A conversation started in the panel is an ordinary private conversation:
**Open in Claude** opens it in the destination, **New** starts another.

## What Claude does, and what it asks first

When you ask Claude to do something, the rule is the one written on the new
conversation page: **what only touches you happens right away and can be
undone; anything that touches others asks you first.**

**Done right away.** The conversation shows a line in the past tense with the
code of what changed — *Created ACQ-31 "Try" · assigned to you* — and
**Undo** next to it. **Undo** says *asks for your code* when undoing needs your
second factor. If someone changed the object afterwards, the line says so and
can't undo it from there. Undoing several changes made together is one
**Undo both** / **Undo all N**.

**Asked first.** Claude writes why (*I'm asking first: it notifies Marco
Bellini*) and shows a card, **Claude proposes · N changes**, with what each
change does: who it notifies, whether it starts an automation, whether it
**Can't be undone**, whether it asks for your code, or whether it starts
Claude's work (which can't be undone). You **Confirm** (or **Confirm all**,
or confirm only some), **Edit** a task or a request before creating it, or
**Cancel**. Only the person who asked can decide on a proposal, and a proposal
left too long expires without changing anything.

What Claude can do covers most of what you do in the app with your
permissions: tasks (create, change, plan, comment, delete), requests (send,
turn into a task, archive, reopen), starting Claude's work on a task,
milestones, saved filters, your alerts, archiving or pausing a project, project
and instance settings, members and roles, and building automations (below).
Ask Claude what it can do: it answers with its list.

**What Claude never does.** It answers with a sentence and a link to where you
do it yourself:

- approve or reject a plan, answer Claude's own question, or merge a pull
  request;
- turn an automation on;
- write in the decision log (*written by people, not by me*);
- create or show tokens, keys or invite links;
- act on servers;
- send an email or a support reply;
- deploy: *Stubwise doesn't deploy: merging a pull request is as far as it
  goes*.

### Drafts

Claude can write a draft into a field for you: a task's description, the
release notes of a pull request, the body of an email or a reply in
[Mail](/docs/app/mail-calendar/). The field gets the text marked **Claude's
draft · edit it before sending** (or *before saving*). If the field already has
text, Claude asks whether to **Replace** it or **Add below**. A draft is never
sent or saved by Claude: you do that.

### Building an automation

Ask Claude for an automation in plain words (*when an urgent support request
arrives, create a task and notify the team*). It may ask you to choose (a
department, a project), then creates the automation as a **draft, off**, owned
by nobody yet, and **tests it** on examples: the test has no effects, and the
conversation says what it *would* do or that it *wouldn't start*. Then the
builder opens on the test. Turning it on is yours: see
[Automations](/docs/app/automations/).

## Suggestions

On a few pages a quiet line offers help when there's something Claude could
do: **Claude can help you** write the release notes (a pull request), build an
automation (a project's Automations), understand why the project is stalled
(the Overview), summarize this month's spend (AI usage). Clicking opens the
panel with the request written but **not sent**. **Not now** hides it for good.

## Traces of what Claude did

Everything Claude does for you is recorded **as you**, with a mark: the change
log, the task's history, notifications and the day's activity say **Claude on
behalf of Giulia Ferri** changed… The change log (project and Administration)
has a **Made with Claude** filter. An undone change is recorded as such, and a
notification for an undone change says *Undone by…*.

## Work sessions

Every time Claude works on its own — a run on a task, a correction of a pull
request, a review, a request refinement, Docs, a brief or a report — there's a
**session**: a live transcript of what it says and which tools it uses. You
follow it from **Working now**, from the task's **Claude** section (**Open
session**, **Follow here** to watch it in the panel) or from a notification.
How sessions work, who can write in them and what each state means is in
[Agent sessions](/docs/ai-pipeline/agent-sessions/).

A task can also be **assigned to Claude** in the projects where Claude is a
member: see [Tasks](/docs/app/tasks/).

## Budget

When the instance's monthly AI budget is used up, Claude can't answer until
it's raised or the month ends; what you wrote stays in the box (*Not sent*).
The budget is set in **Administration → AI → Budget & language**.
