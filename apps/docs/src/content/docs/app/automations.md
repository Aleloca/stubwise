---
title: Automations
description: "Rules that start from an event and run steps on their own: building, testing, turning on, approvals, runs and their log, general automations and incoming webhooks."
---

An **automation** is a procedure Stubwise runs on its own when something
happens: *when a request arrives, create a task for Support and notify the
lead*, *every Monday, email the client and wait for the reply*. Each one has a
start, a list of steps, an owner it acts as, and a log of every run.

They live in the **Automations** destination in the rail
(`https://DOMAIN/#/automations`) and in each project's **Automations**
section (`#/p/ACQ/automations`).

:::note[Not the pipeline's automation]
This page is about the automations you build. When Claude starts fixing a task
on its own, and the PR review, are set in **Administration → AI → Automation**:
see [AI automation](/docs/ai-pipeline/automation/). The project's switches
(Docs every night, daily report, backlog discovery, pulse, weekly brief) are
in **Project → Settings → Automations**.
:::

## Who can do what

- `automations.manage` in a project: create, change, test, turn on and pause
  that project's automations. Project Leads have it; Developers and Legacy
  Members don't.
- `automations.general.manage` (instance): the **general** automations, which
  belong to no project, and deciding their runs.
- `integrations.manage` (instance): **Sources** (incoming webhooks) and the
  **Clients and projects** table.

Anyone sees the automations of the projects they can see, read-only.

## The Automations destination

The column has **New automation** (with the permission), then:

- **All automations** — code (`ACQ-A1`, or `AUT-1` for a general one), name,
  status (**Active**, **Paused**, **Draft**), owner, how it starts, how many
  steps and runs;
- **Runs in progress** — the runs of every automation (`?view=runs`);
- **Needs attention** — **Automations with problems** and **Runs to sort out**.
  A dot means something is waiting for you;
- **Drafts**;
- **Sources** (with `integrations.manage`);
- **Projects** — **General** and each project with automations, as shortcuts
  of the project filter.

A project's **Automations** section shows its runs in progress, its own
automations, and the general automations that acted there.

## Building one

**New automation** asks for a name and the project (or **Across projects
(general)**), and lets you start from a **Blank automation** or a template.
A template's approvers, departments and source arrive empty and are marked as
problems to complete. The **builder** (`#/automations/<code>/edit`) shows the
steps from top to bottom; changes are saved as you go, and the list of
**problems** must be empty before you can test or turn it on.

**How it starts**:

- **Started by hand** (**Run now**, in the ⋯ menu);
- **On a schedule** — every day, every week or every month at a time;
- a Stubwise event: **When a task is created**, **When a task is closed**,
  **When a request arrives**, **When a request is converted**, **When a
  milestone is reached**, **When an email arrives in the owner's mailbox**;
- **When "…" sends an event** — an incoming webhook (see
  [Sources](#sources-and-incoming-webhooks)).

A start can have a filter: an event that doesn't match it doesn't start a run.

A task or a request that is **born already closed** is not an event: a task
created directly in a closed status (for example **Done** chosen when
creating it, or **Already done** on a mail proposal) starts neither **When a
task is created** nor **When a task is closed**, and a request created
archived doesn't start **When a request arrives**. To start those
automations, create the task open and then close it.

**Steps**:

| Step | What it does |
| --- | --- |
| **Create task** | A task in the project, for a person, a department or a project role. |
| **Create milestone** | A milestone in the project. |
| **Create request** | A request in the project's [Requests](/docs/app/requests/). |
| **Notify** | A notification to a person, a department or a project role. |
| **Send email** | An email from the owner's mailbox (connected in [Mail](/docs/app/mail-calendar/)). No attachments. |
| **Wait** | Some days, a reply to an email, or until a task is closed — with a limit. |
| **Ask Claude** | An instruction, the data it reads, and the **exits** Claude can choose from. Claude chooses only among the exits you drew, and writes why. |
| **Condition** | Takes one branch or the other. |
| **For each** | Repeats steps for every item of a list. |
| **Repeat until** | Repeats steps until something is true, at most N times. |
| **Start another automation** | Starts one of your automations. |

A step can **need approval** — by the owner or by a project role — before it
runs. An approval really blocks the run: nothing skips it.

A chain of automations starting each other stops after **3** runs, and an
automation is never restarted by an event that its own run produced.

### Testing

**Test** runs the automation step by step on an example, and **nothing is
real**: no tasks, emails or notifications are created, the Drive and the
mailboxes aren't really read, and other automations it would start don't run.
If the automation has **Ask Claude** steps, the test says how many times it
asks Claude and the estimated cost from the instance's monthly AI budget, and
you confirm with **Test with Claude**.

## Turning it on, versions and pausing

**Turn on** asks for confirmation and says it clearly: from now on the
automation acts with **your** permissions and **your** mailbox. You become
the owner, and the dialog warns if a step would fail because you can't, for
example, create tasks in that project.

Once active, edits are a **draft** of the next version; the running version
keeps working until you **Publish** it (which also makes you the owner).
Runs in progress finish with the version they started with.

**Pause** stops new events from starting runs — events that arrive while it's
paused are **not recovered** — and runs in progress stop before their next
step, resuming when it's turned back on. An automation is also paused on its
own when its owner's mailbox can no longer be used or the owner loses a
permission it needs.

Claude can build and test an automation for you, but **never turns one on**:
see [Claude](/docs/app/working-with-claude/#building-an-automation).

## Runs

Each run (`#/automations/<code>/runs/<n>`) opens with a **Now** box that says
what's happening in one sentence, then the **log**, read top to bottom: each
step with its time, its data, its outcome, for Claude the exits it could
choose and the one it chose with its reason, and the code of everything it
created. Tasks and milestones created by a run show **Created by automation**
with a link to the run.

A run is **Running**, **Waiting** (for approval, for a project, or for an
event), **Suspended**, **Done**, **Failed** or **Cancelled**. From the run you
can **Cancel run**, **Retry** a failed step or **Skip** it.

**Approvals** and **Which project should this run work in?** arrive in
**Decide** on the [Home](/docs/app/home/): **Approve**, **Approve with
changes**, **Reject**, or **Choose** the project.

**Ask Claude** steps count towards the monthly AI budget: when it's used up,
they wait and start again on their own when the budget is available.

## General automations

A general automation belongs to no project and works in the **client's
project**: it finds it in **Clients and projects**, a table on the Sources page
that links a client (an email domain or a CRM id) to a project. If the client
isn't there, or the owner can't see its project, the run waits and asks its
owner to choose.

## Sources and incoming webhooks

**Sources** (with `integrations.manage`) are where the events that start
automations come from. **Connect → Incoming webhook** creates an address:
send it a `POST` with a JSON body. The address is shown **only when it's
created**; regenerating it makes the old one stop working at once. Paste an
example of what it receives to get its **fields**, which automations can then
use; **Simulate an event** tries it. Each source shows the latest events it
received, including duplicates and rejected ones.

Each automation that starts from a webhook has its own limit, chosen by
whoever manages it (by default 60 events per minute and 5,000 per day). It
never goes above the instance maximum, set on the server with
`AUTOMATION_WEBHOOK_MAX_PER_MINUTE` and `AUTOMATION_WEBHOOK_MAX_PER_DAY`
(default 600 and 50,000).

:::note[Not the same as the inbound webhook]
These webhooks start automations. The project's
[inbound webhook](/docs/integrations/inbound-webhook/) creates tasks.
:::
