---
title: Requests
description: "Ideas and needs for a project, gathered and deduplicated by the intake, refined with Claude and turned into tasks when they're ready."
---

Not everything someone asks for is a task to start now. **Requests** are the
ideas, needs and problems people propose for a project: Stubwise gathers them,
merges the ones that say the same thing, and the team decides which ones become
tasks. Each project has its own **Requests** section, in the project column:
`https://DOMAIN/#/p/ACQ/requests`.

## Who can do what

Three project permissions decide it (see
[Roles and members](/docs/admin/roles-and-members/)):

| Permission | What it allows |
| --- | --- |
| `backlog.create` | **New request**: send a request to the project. The Contributor preset has it. |
| `backlog.view_all` | See every request of the project. Without it you see only the requests you asked for. |
| `backlog.edit` | Change urgency, size and risk, **Refine with Claude**, **Merge into…**, **Archive**, **Reopen**, accept the intake's suggestions, remove a design or a plan. |

**Turn into task** needs `tickets.create` in the project. Someone who can do
none of these sees a line saying that the team reviews requests and decides
what becomes a task.

## The list

The page lists the project's requests grouped by status, with code
(`ACQ-R4`), title, who asked, urgency and size. The **Status** menu shows
**Open** requests by default (or **All**, or a single status), and the search
box filters by code, title and description.

| Status | Meaning |
| --- | --- |
| **New** | Just arrived. |
| **Being refined** | A refinement with Claude has started on it. |
| **Ready** | Clear enough to become a task. |
| **Turned into task** | Converted: the request is read-only and links to its task. |
| **Archived** | Set aside. Reversible with **Reopen**. |

Clicking a request opens it in the side panel; the address becomes
`…/requests?request=<id>`, so you can share it.

## Where requests come from

- **New request**, on the Requests page, from **⌘K** or from Claude (see
  [Claude](/docs/app/working-with-claude/)).
- **Feedback and feature requests** arriving as tasks — from the SDK's
  feedback, the [support widget](/docs/integrations/widget/), the
  [inbound webhook](/docs/integrations/inbound-webhook/), a task created by
  hand — when the project has **Backlog discovery** on (below). This includes
  tasks that triage reclassifies as feedback or feature after they're created.
  The original task is closed automatically with a comment linking the
  request.
- A **support conversation** (**Open the request**, see
  [Support](/docs/app/support/)) or a **chat message**: the request remembers
  where it came from.
- A **product page** in Docs: **⋯ → Propose backlog items** (or **Propose
  backlog items from this section** from a heading) makes Claude propose one
  request per list item or to-do of the page, which you confirm in its panel.
  Lines already proposed from that page are left out. The page then lists the
  requests under **From this page**, and each request shows **From the doc:**
  with a link back.
- An [automation](/docs/app/automations/) step **Create request**, or Claude
  Code through the [MCP tools](/docs/integrations/claude-code-mcp/).

### Enabling it

Requests created by hand always land in Requests. Routing feedback and feature
tasks there is the project's **Backlog discovery** switch, in **Project →
Settings → Automations**, off by default (needs `project.settings.manage`).
When it's off, feedback and features stay tasks. The project's **Pulse**
(Claude proposing requests to restart from when the project sits still) needs
Backlog discovery on.

## The intake: one request per need

A new request goes through the **intake**: Claude writes it up (title,
description, a first estimate of urgency, size and risk) and compares it with
the project's other requests by meaning, not by words:

- if it's essentially the same as an existing one, it is **merged into it**:
  the existing request now counts one more requester (*Requested 3 times*) and
  you're told *Merged into ACQ-R12: someone had already asked for this, and now
  you follow it*;
- if it's close but not the same, it's created and marked **Similar to "…"**,
  so whoever edits requests can judge;
- otherwise it's created as a new request.

While the intake runs, the dialog says *Sending… checking whether someone
already asked for this*; if it takes longer, the request appears in Requests
when it's registered.

The intake never overwrites what people decided. When it has better estimates
for a request someone already edited, it shows them under **Suggested by the
intake**, with the old value next to each: **Accept all** or **Dismiss**.

### Merging by hand

**More actions → Merge into…** (with `backlog.edit`) picks another open request
of the same project. The merged one is archived, its requesters follow the
target, and Claude rewrites the target to include both (*Merging into ACQ-R12:
Claude is rewriting it*). The merged request shows **Merged into "…"**; the
target lists it under **Merged here**.

## The request panel

The panel shows status, **Urgency**, **Size**, **Risk** and its note (each one
a menu if you have `backlog.edit`), the date it was sent, then a **Next step**
line that follows the request after it becomes a task (plan being prepared,
waiting for approval, change ready to merge, done). Below:

- **Description** — the original request;
- **Design** and **Plan** — written by a refinement with Claude. The plan is
  always marked **Not approved**: approving plans happens on the task (see
  below). With `backlog.edit` you can remove either one;
- **Requested by** — everyone who asked, including the people whose requests
  were merged here. *Nobody on the team* means it came from outside (for
  example a customer through Support);
- **Similar requests** and **Tasks from this request**.

**More actions → Export** has **Copy as Markdown** and **Download .md**, for
example to put the design in your repository's `docs/`.

## Refinement session

**Refine with Claude** (with `backlog.edit`, on a request that is new, being
refined or ready) opens a conversation with Claude about that request. The
work area switches to the conversation (`…?request=<id>&refine=1`), and the
request stays at the side, updating live as Claude writes. Leave with
**← Requests**: the session stays open.

Claude reads the request, the similar ones and **all the repositories of the
project, read-only**, and as you talk it writes straight into the request:

- the **design** and the **implementation plan**;
- the **title**, **urgency**, **size**, **risk** and its note.

Each change is a line in the conversation (*Updated the design of ACQ-R4 ·
See*), and the field is marked **Updated by Claude · now** for a moment. The
previous value of anything Claude overwrites is kept as a revision.

Claude does **not** create, merge, archive or convert requests, does not
change their status, and does not ask button-style questions: it talks to you
in the conversation. The first refinement moves a **New** request to **Being
refined**; that change is made by Stubwise, not by Claude. Typing **/** in the
message box lists the skills of the plugins enabled on the project (see
[Plugins and skills](/docs/ai-pipeline/plugins/)).

**One session per request.** If one is already open, the panel shows **Open
refinement** instead of starting another. The session is also listed in
**Claude → Working now** while Claude writes.

**Who writes.** Anyone with `backlog.edit` in the project can write, **Stop**
Claude's turn and close the session. People without it can see the design and
plan in the panel, but not follow the conversation.

**Turns.** Claude works one turn at a time. A message sent while Claude is
idle starts the next turn; turns are queued instance-wide, so a turn can wait
for a free slot. A message is never dropped for timing. It is **not
delivered** — and the conversation shows **Resend** — only if:

- you stopped the turn before Claude read it;
- the turn failed before Claude read it;
- the session was closed in the meantime;
- the instance's monthly AI budget is used up and you don't have
  `plans.approve` in the project.

**Closing.** **Close the session** asks first (*Claude stops and the request
keeps what was written*). An idle session also closes by itself after
`BACKLOG_REFINE_IDLE_MINUTES` (default 30). After closing, **Start a new one**
opens a new refinement. When the request is turned into a task or archived,
the session closes for good (*Closed: the request was turned into a task or
archived*).

:::caution[A written plan is not an approved plan]
A plan written in a refinement changes nothing about approval. When the request
becomes a task and Claude starts working on it, the plan goes through the usual
plan-approval gate: only someone with `plans.approve` in the project approves
it.
:::

## Turning it into a task

**Turn into task** (with `tickets.create`) opens the new-task dialog filled in
from the request. The task keeps the link to the request, and the request
becomes **Turned into task**, read-only, with the task under **Tasks from this
request**. Work on the task from there: see [Tasks](/docs/app/tasks/).

The requests waiting for this also appear on your Home, in the **New
requests** block, if you can create tasks in their project: **Turn into
task** works from there too. They don't appear in Decide. See
[Home](/docs/app/home/#new-requests).

**Archive** sets a request aside (with **Undo** right after); **Reopen** brings
it back to the status it had.

A request can also be archived on its own, when an email in its conversation
says it's done, or be suggested for closing by a release; **Reopen** undoes
it. See [Closing what's done](/docs/app/closures/).

## Configuration

Worker environment variables (see the
[configuration reference](/docs/reference/configuration/)):

| Variable | Default | Notes |
| --- | --- | --- |
| `BACKLOG_POLL_SECONDS` | `20` | Poll interval of the request job queue. `0` disables it. |
| `BACKLOG_MERGE_THRESHOLD` | `0.90` | Similarity (0–1) above which the intake merges into an existing request. |
| `BACKLOG_SIMILAR_THRESHOLD` | `0.78` | Similarity above which a request is marked "similar to". Must be ≤ the merge threshold. |
| `BACKLOG_MODEL` | `sonnet` | Model of the intake and the estimates. |
| `BACKLOG_AGENT_TIMEOUT_MS` | `900000` | Timeout (15') of each intake run. |
| `BACKLOG_REFINE_MAX_TURNS` | `15` | Max agentic turns per refinement turn. |
| `BACKLOG_REFINE_IDLE_MINUTES` | `30` | Idle minutes before a refinement session closes. |
