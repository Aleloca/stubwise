---
title: Notifications
description: "Where Stubwise tells you things: the notifications panel, the Decide block of your Home, alerts on your phone, and outgoing webhooks (Slack, Discord or generic JSON) for the team's channels."
---

Stubwise reaches people in three ways:

- **in the app**: the **Notifications** panel (the bell) for what happened, and
  the **Decide** block of your [Home](/docs/app/home/) for what is waiting for
  *your* decision;
- **on your phone**, as push notifications of the
  [mobile app](/docs/getting-started/mobile-app/), for the alerts you choose;
- **on the team's channels**, through **outgoing webhooks** (Slack, Discord or
  generic JSON) that an admin sets up for the whole instance.

## What you hear about: Preferences → Notifications

**Preferences → Notifications** (`https://DOMAIN/#/preferences/notifications`)
lists your projects, pinned ones first, and for each project the kinds of alert
you can subscribe to — **New PR**, **Release failed**, **Claude's work failed**,
**Server in trouble**, **Weekly brief** and so on, each with a sentence saying
when it fires. Every row has two switches: **App** (the notifications panel)
and **Phone** (a push notification to the Stubwise app on your phone). You only
see the kinds you are allowed to receive in that project.

Some rows can't be switched off, and say why. **Decisions** — plans to approve,
Claude's questions, proposals on an idle project — always reach you in the
**Decide** block of your Home, whatever you set here.

From an alert in the notifications panel you can also turn that kind off for
its project in one gesture (**Don't alert me about this in ACQ**), with an undo. The
panel has three tabs — **New**, **Snoozed**, **Archived** — and each card can
be marked as read, snoozed or archived.
**Mark all as read**, at the top of the panel, marks every unread
notification as read in one go (it's off when there is nothing to read). It
only marks them read: nothing is archived, and what waits for you in Decide
stays there.

More on the preferences page in [Preferences](/docs/app/preferences/).

## When a task is assigned to you

When someone else gives you a task, you get **A task was assigned to you**:
when they move an existing task to you, and also when they **create** a task
already assigned to you — from the app, from Claude Code, by turning a
request into a task, or by confirming a mail or meeting proposal. It is
personal: it reaches only you, and only if you can see the task.

You don't get it when:

- you assign the task to **yourself**;
- the task is **born closed** (for example created directly as done, or with
  **Already done** on a mail proposal);
- the task goes to **Claude**;
- the task comes from **outside**: the SDK, the support widget, an incoming
  webhook, the API — there the assignee is set by what arrives, not by a
  person;
- the task is created by an **automation**: you get **Task created by
  automation** instead, one alert for one fact.

## When something closes on its own

When a task or a request closes by itself because an email in its
conversation says it's done, the people involved who can edit it get
**Something closed automatically**, with the item and the reason, and
**Reopen** on the item. The row is on by default in **Preferences →
Notifications** and can be turned off there; the **Phone** switch starts
off. See [Closing what's done](/docs/app/closures/).

## When the AI asks a question

While it is **planning** a fix, Claude can run into a fork it shouldn't settle
on its own: which of two behaviours to keep, whether an edge case is in scope,
where a new option belongs. Rather than guessing, it **stops and asks**.

**What the question looks like.** A short question with **two to four options**,
each usually followed by one line on what choosing it entails. One option can be
marked as **Recommended**, and most questions also accept an answer **in your
own words** (**Other…**).

**Where it arrives.** In the **Decide** block of your Home (**Claude asks**),
where you pick an option or write your answer and send it; on the task itself,
in its **Claude** section; and, if a webhook has the event on, on the team's
channel as `job.awaiting_input`.

**Who can answer.** The person who started that run, as long as they can still
see the project, and anyone with `plans.approve` in the project. When the run
was started by the automation there is no requester, so it's the people with
`plans.approve`. The **first answer wins**: whoever answers afterwards is told
who already did, and nothing is done twice.

**What happens next.** The job is neither failed nor cancelled: it simply
**waits**, with no deadline, and resumes planning from where it stopped, taking
your decision as settled. Answering is the only way to close the question, and
re-launching the fix while it waits is refused, because that would throw away
the work already done. The question and the answer stay in the task's history.

:::note[Only runs that plan can ask]
A question can only come from a run that is **planning**. A fix that is
executing a plan you already saved or approved never asks: it works straight
through to the pull request.

There is also a ceiling on how many questions a single run may ask (**5** by
default, see
[`AGENT_QUESTION_MAX_ROUNDS`](/docs/reference/configuration/#worker)). Past
that, Claude decides on its own and writes the choice it made into the plan, so
a fix can't bounce back and forth forever.
:::

## The pulse on idle projects

Some projects go quiet: nobody has started anything in days, and meanwhile the
project's [Requests](/docs/app/requests/) have ideas waiting to be picked up.
The **pulse** is the nudge for exactly that moment — a short message that says
*"nothing is running on this project; here are the two or three items worth
starting from"*.

**What it looks like.** In the **Decide** block of your Home: *"ACQ has been
idle for 9 days. Pick what to start."*, with up to **three requests** as
options. Each shows its **urgency** and its **effort** (1 to 5), and the first
one is marked **Suggested** — the ordering is a plain ranking of urgency and
effort, not a guess by the AI.

**When it arrives.** Once a day at most, inside a fixed window — by default
**09:00**, on weekdays only, in the instance's time zone (see
[`PULSE_SEND_HOUR` and friends](/docs/reference/configuration/#proactive-pulse-worker)).
And no more often than every **N days per project**, three by default. So it
behaves like a standup, never like an alert.

**When it stays silent** — this is the part that matters most. The pulse only
fires when the project is genuinely idle: no AI job running or on hold, no
question waiting for an answer, no plan waiting for approval, no open pull
request from the pipeline, no backlog work in progress. If the project is
stopped because *somebody has to decide something*, that decision is already in
your Home and the pulse doesn't pile a second one on top of it. It also stays
silent when there is nothing eligible to propose.

**Who receives it.** The full admins and the people following the project.
Only who has `runs.start` in the project can act on it.

**What happens when you start one.** Pick an option and press **Start**. In one
go, Stubwise turns that request into a **task** and starts Claude on it. The
run **always stops at plan approval**: with a plan already saved on the request
it waits for approval right away, otherwise Claude plans first and then stops.
Someone with `plans.approve` approves — or rejects — exactly as for any
[plan approval](/docs/ai-pipeline/automation/); nothing is written to your
repository before that. The row then says which task was started.

Only the **first click wins**: the pulse goes to several people, and whoever
presses second is told it was already started, and nothing runs twice. If the
proposal is out of date, nothing is started and the row says so. With the
monthly AI budget used up, **Start** is off until the budget is raised or the
month ends.

**Ignoring it is a valid answer.** A proposal is a suggestion: **Not now** puts
it away. And when a newer pulse arrives for the same project, the previous one
is closed on its own — you never accumulate stale lists of proposals.

**Turning it on (and off).** The pulse is **per project** and **off by
default**. In **Project → Settings → Automations** (`project.settings.manage`),
the **Pulse** switch enables it and **Pulse: every how many days** sets the
cadence (1 to 30). It needs **Backlog discovery** on the same project — without
a backlog there would be nothing to propose. To silence the pulse across the
whole instance regardless of the per-project switches, set
[`PULSE_POLL_MINUTES=0`](/docs/reference/configuration/#proactive-pulse-worker).

## Outgoing webhooks

An **outgoing webhook** posts a message to a chat channel or an endpoint of
yours when something happens in any project. They live in
**Administration → Outgoing webhooks** and need the instance permission
`integrations.manage`; they apply to the whole instance.

You can have up to **20** webhooks, and each one has its own:

- **Name** and **Address** (an `https` URL). Anyone who can manage the
  integrations can read the address; changing it asks you to confirm your
  identity again.
- **Format**: **Slack**, **Discord** or **JSON** (generic). The format decides
  the shape of the body; the page explains **How to get the address** for each.
- **Events**: the ones it receives, grouped as below. A webhook receives only
  the events it has chosen.
- **Send messages**: the switch that pauses that webhook without losing its
  configuration.
- **Signing secret**: every message carries an `X-Stubwise-Signature` header
  signed with it (see [Verifying the signature](#verifying-the-signature)).
  The secret is shown once, when the webhook is created or the secret is
  regenerated.

The **Preview** shows the exact body that would be sent for the selected event
in the selected format, built by the same code as the real delivery. **Send a
test** posts a sample event to the *saved* address and tells you the outcome
(delivered, credentials refused, error from the address, unreachable).

### The events

| Group | Event id | In the app |
| ----- | -------- | ---------- |
| Tasks and requests | `ticket.created` | New task from the SDK or the widget (also a new request in the backlog: `request.created`) |
| | `task.created_by_automation` | Task created by an automation |
| | `support.request` | New request from a customer, in Support |
| Claude's work | `job.plan_review` | Plan waiting for approval |
| | `job.awaiting_input` | [Claude asked a question](#when-the-ai-asks-a-question) |
| | `job.held` | Work on hold (automation gate, effort threshold) |
| | `job.budget_held` | Work on hold: a cost budget was reached |
| | `job.failed` | Claude's work failed |
| Pull requests and releases | `job.pr_opened` | Pull request opened by Claude |
| | `job.pr_closed` | Pull request closed without merge: the task is reopened |
| | `review.completed` | Pull request review done, with its verdict |
| | `pr.analysis_issues` | Problems found in a pull request |
| | `release.merged` | Merged to production |
| | `release.succeeded` | Release succeeded |
| | `release.failed` | Release failed |
| Docs | `docs.limit_paused` | Docs paused, or the nightly run needs attention (`docs.nightly_attention`) |
| | `docs.release_note` | New release note — no longer sent: a release announces itself with `release.merged` |
| Servers | `monitor` | Server in trouble, down or back to normal (`monitor.alert`, `monitor.recovered`) |
| | `server.diagnosis_ready` | Claude's diagnosis of a server is ready |
| Project | `project.pulse` | [Proposal for an idle project](#the-pulse-on-idle-projects) |
| | `project.brief` | Weekly project brief |

Personal notifications — a mention, an assignment, a mail proposal, a security
alert — never go to a webhook: they are for one person, not for a shared
channel.

### Delivery characteristics

- A **`POST`** request with the **`Content-Type: application/json`** header.
- A timeout of about **10 seconds** per request; a network error, a timeout or
  a non-2xx response counts as a failed attempt.
- Failed deliveries are **retried** with an increasing wait (30 s, 60 s,
  120 s…), up to **5 attempts**; then the delivery is given up. A webhook that
  fails never holds back the others, nor the work that produced the event.
- The texts (`message`) are in the instance's
  [content language](/docs/ai-pipeline/configuration/).

### Verifying the signature

When the webhook has a signing secret, each request carries:

```
X-Stubwise-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
```

To verify it, recompute the HMAC-SHA256 with the secret over the string
`<t>.<body>` — using the **raw** body as received — and compare it with `v1` in
constant time. `t` lets you reject a request that is too old. Slack and Discord
ignore the header.

## Slack

1. Go to [api.slack.com/apps](https://api.slack.com/apps).
2. Press **Create New App** → *From scratch*, choose a name and a workspace.
3. In the side menu open **Incoming Webhooks** and turn it on.
4. Press **Add New Webhook to Workspace** and choose the channel.
5. Copy the address it gives you (`https://hooks.slack.com/services/...`) and
   paste it as the webhook's **Address**, with the **Slack** format.

The Slack message is a `{ "text": "…" }` in *mrkdwn*, with links in the
`<url|label>` style.

## Discord

1. Open the channel settings (the gear next to the channel name).
2. Go to **Integrations** → **Webhooks**.
3. Press **New Webhook** (you can call it Stubwise).
4. Press **Copy Webhook URL**.
5. Paste the address into Stubwise, with the **Discord** format.

The Discord message is a `{ "content": "…" }` in markdown, with links in the
`[label](url)` style.

## Generic webhook: payload contract

With the **generic JSON** format your endpoint receives a `POST` request with
`Content-Type: application/json`. The body is a flat, machine-readable object: the event, the project, a
readable message and a link. The fields of the events of the original catalog
are described below; the newer events (releases, PR analysis, release notes,
servers, support requests, automations) carry their own fields — the
**Preview** in the webhook's page shows the body of each one.

### Fields

| Field          | Type             | Presence                | Description                                              |
| -------------- | ---------------- | ----------------------- | ------------------------------------------------------- |
| `event`        | string           | always                  | Event type: one of the `kind`s listed above.            |
| `ticketNumber` | number           | events anchored to a ticket | The ticket number.                        |
| `title`        | string           | events anchored to a ticket | The ticket title.                         |
| `projectName`  | string           | always                  | The project name.                                       |
| `message`      | string           | always                  | Human-readable summary of the event, no markup. Rendered in the instance's [content language](/docs/ai-pipeline/configuration/) (not always English). |
| `ticketUrl`    | string           | events anchored to a ticket | Link to the task in the Stubwise app (`https://DOMAIN/#/p/CODE/tasks?task=CODE-n`). |
| `source`       | string           | only `ticket.created`   | SDK source: `sdk_error` or `sdk_feedback`.              |
| `prUrl`        | string           | only `job.pr_opened` / `job.pr_closed` / `review.completed` | Pull request URL. |
| `costUsd`      | number \| null   | only `job.pr_opened`    | USD cost of the fix run (`null` if unknown).            |
| `summary`      | string \| null   | `job.pr_opened`, `job.plan_review`, `review.completed` | A short summary of the PR, the plan or the review (`null` when none was generated). |
| `type`         | string           | only `job.held`         | Ticket type (re)classified by triage.                   |
| `effort`       | number           | only `job.held`         | Estimated effort, from 1 to 5.                          |
| `scope`        | string           | only `job.budget_held`  | Which budget was hit: `ticket` or `monthly`.            |
| `limitUsd`     | number           | only `job.budget_held`  | The budget ceiling in USD.                              |
| `spentUsd`     | number           | only `job.budget_held`  | The cost already spent in USD.                          |
| `verdict`      | string \| null  | only `review.completed` | Review verdict: `approve` or `request_changes`. `null` when a review failed inside an automatic series of the [correction loop](/docs/ai-pipeline/automation/) and stopped it (`cycle.stoppedReason` is then `review_failed`). |
| `cycle`        | object \| null  | only `review.completed` | The [correction loop](/docs/ai-pipeline/automation/) at the time of the review: `{ "round", "max", "stopped", "stoppedReason" }` — automatic corrections so far in this series, the project's cap, whether the automatic loop stopped, and why (`cap` or `review_failed`; may be missing on older events, where `stopped: true` always means the cap). Always present, `null` for a PR not opened by Stubwise. |
| `questionId`   | string           | only `job.awaiting_input` | Id of the question being asked (the anchor an answer refers to). |
| `round`        | number           | only `job.awaiting_input` | Which question this is within the run (`1` = the first). |
| `question`     | string           | `job.awaiting_input` and `project.pulse` | The question: as the AI wrote it on `job.awaiting_input`; on `project.pulse` a sentence naming the project and the days it has been idle, composed in Italian (it does not go through the content language). |
| `options`      | array            | `job.awaiting_input` and `project.pulse` | The options: `{ "label": "…", "consequence": "…" }`, `consequence` optional. Two to four on a question; one per proposal on a pulse, in the same order as `proposals` — there `label` is the item's title and `consequence` its urgency/effort, in Italian. |
| `recommendedIndex` | number \| null | `job.awaiting_input` and `project.pulse` | Index in `options` of the recommended one (`null` if none). |
| `allowFreeText` | boolean         | `job.awaiting_input` and `project.pulse` | Whether an answer written in your own words is accepted too. Always `false` on a pulse: you pick a proposal, you don't write one. |
| `pulseId`      | string           | only `project.pulse`    | Id of this set of proposals (the anchor its copies share).       |
| `idleDays`     | number           | only `project.pulse`    | How many days the project has been idle (`0` when it can't be computed). |
| `projectUrl`   | string           | only `project.pulse`    | Link to the project's Requests in the app (this event has no ticket). |
| `proposals`    | array            | only `project.pulse`    | The backlog items behind the options, aligned with `options`: `{ "backlogItemId", "title", "urgency", "effort" }`, `urgency` and `effort` nullable. |
| `error`        | string           | only `job.failed`       | Error message of the failed fix.                        |
| `repositoryName` | string         | only `docs.limit_paused` | Name of the repository whose generation was paused.    |
| `docsUrl`      | string           | only `docs.limit_paused` | Link to the repository's Docs in the app (this event has no ticket). |
| `reason`       | string           | only `docs.limit_paused` | The pause reason, as a stable code: `provider_limit` (the AI provider's usage limit) or `background_threshold` (the weekly threshold for background work, on every AI account). |

### Examples per event

`ticket.created`:

```json
{
  "event": "ticket.created",
  "ticketNumber": 128,
  "title": "TypeError: cannot read 'id' of undefined at checkout",
  "projectName": "web-shop",
  "message": "New ticket #128 — TypeError: cannot read 'id' of undefined at checkout (web-shop, sdk_error).",
  "ticketUrl": "https://stubwise.example.com/#/p/WEB/tasks?task=WEB-128",
  "source": "sdk_error"
}
```

`job.pr_opened`:

```json
{
  "event": "job.pr_opened",
  "ticketNumber": 128,
  "title": "TypeError: cannot read 'id' of undefined at checkout",
  "projectName": "web-shop",
  "message": "PR opened for #128 — TypeError: cannot read 'id' of undefined at checkout.",
  "ticketUrl": "https://stubwise.example.com/#/p/WEB/tasks?task=WEB-128",
  "prUrl": "https://github.com/acme/web-shop/pull/342",
  "costUsd": 0.18,
  "summary": "Guards the checkout against a cart without items."
}
```

`job.pr_closed`:

```json
{
  "event": "job.pr_closed",
  "ticketNumber": 128,
  "title": "TypeError: cannot read 'id' of undefined at checkout",
  "projectName": "web-shop",
  "message": "PR closed without merge — ticket reopened: #128 — TypeError: cannot read 'id' of undefined at checkout.",
  "ticketUrl": "https://stubwise.example.com/#/p/WEB/tasks?task=WEB-128",
  "prUrl": "https://github.com/acme/web-shop/pull/342"
}
```

`job.held`:

```json
{
  "event": "job.held",
  "ticketNumber": 131,
  "title": "Add CSV export to the order history",
  "projectName": "web-shop",
  "message": "#131 awaiting review — Add CSV export to the order history (feature, effort 4/5).",
  "ticketUrl": "https://stubwise.example.com/#/p/WEB/tasks?task=WEB-131",
  "type": "feature",
  "effort": 4
}
```

`job.plan_review`:

```json
{
  "event": "job.plan_review",
  "ticketNumber": 131,
  "title": "Add CSV export to the order history",
  "projectName": "web-shop",
  "message": "Plan awaiting approval — #131 — Add CSV export to the order history (web-shop).",
  "ticketUrl": "https://stubwise.example.com/#/p/WEB/tasks?task=WEB-131",
  "summary": null
}
```

`job.awaiting_input` (the whole question travels in the payload: a consumer can
render it without calling the API):

```json
{
  "event": "job.awaiting_input",
  "ticketNumber": 131,
  "title": "Add CSV export to the order history",
  "projectName": "web-shop",
  "message": "AI has a question on #131 — Add CSV export to the order history: Should the export include cancelled orders?",
  "ticketUrl": "https://stubwise.example.com/#/p/WEB/tasks?task=WEB-131",
  "questionId": "7d4e9a1b-3333-4444-8555-666677778888",
  "round": 1,
  "question": "Should the export include cancelled orders?",
  "options": [
    {
      "label": "Valid orders only",
      "consequence": "The total matches the revenue figures."
    },
    { "label": "All of them, with a status column" }
  ],
  "recommendedIndex": 0,
  "allowFreeText": true
}
```

`job.budget_held`:

```json
{
  "event": "job.budget_held",
  "ticketNumber": 130,
  "title": "Refactor the checkout flow",
  "projectName": "web-shop",
  "message": "Budget exceeded (ticket) — #130 Refactor the checkout flow (web-shop): spent $2.34 of $2.00 limit. Job on hold; start it manually to override.",
  "ticketUrl": "https://stubwise.example.com/#/p/WEB/tasks?task=WEB-130",
  "scope": "ticket",
  "limitUsd": 2,
  "spentUsd": 2.34
}
```

`review.completed`:

```json
{
  "event": "review.completed",
  "ticketNumber": 133,
  "title": "Review PR #351 — cart refactor",
  "projectName": "web-shop",
  "message": "PR review completed for #133 — Review PR #351 — cart refactor (web-shop): approval suggested.",
  "ticketUrl": "https://stubwise.example.com/#/p/WEB/tasks?task=WEB-133",
  "prUrl": "https://github.com/acme/web-shop/pull/351",
  "verdict": "approve",
  "summary": null,
  "cycle": null
}
```

`job.failed`:

```json
{
  "event": "job.failed",
  "ticketNumber": 129,
  "title": "Payment not confirmed after the redirect",
  "projectName": "web-shop",
  "message": "AI fix failed on #129 — Payment not confirmed after the redirect: test suite failed after the fix (3 tests red).",
  "ticketUrl": "https://stubwise.example.com/#/p/WEB/tasks?task=WEB-129",
  "error": "test suite failed after the fix (3 tests red)"
}
```

`docs.limit_paused` (an event without a ticket: `repositoryName` and
`docsUrl` replace the `ticketNumber`/`title`/`ticketUrl` fields):

```json
{
  "event": "docs.limit_paused",
  "projectName": "web-shop",
  "repositoryName": "web-shop-api",
  "message": "Docs generation paused for web-shop-api (web-shop): provider usage limit reached. It will resume automatically.",
  "docsUrl": "https://stubwise.example.com/#/p/WEB/docs/web-shop-api",
  "reason": "provider_limit"
}
```

[`project.pulse`](#the-pulse-on-idle-projects) (no ticket either: `projectUrl`
points at the project's Requests, and the whole set of proposals travels in the
payload, so a consumer can render it without calling the API). Unlike `message`,
the pulse's `question` and the options' `consequence` do **not** go through the
instance's content language: the worker composes them in Italian, whatever
language the rest of the payload is in.

```json
{
  "event": "project.pulse",
  "pulseId": "5b7c2e10-4444-4555-8666-777788889999",
  "projectName": "web-shop",
  "idleDays": 4,
  "message": "No work in progress on web-shop (days idle: 4): there are proposals in the backlog.",
  "projectUrl": "https://stubwise.example.com/#/p/WEB/requests",
  "question": "Nessun lavoro in corso su web-shop (giorni di fermo: 4). Da quale proposta partiamo?",
  "options": [
    {
      "label": "Add a CSV export to the order history",
      "consequence": "urgenza alta · effort 2"
    },
    { "label": "Status filter on the order list", "consequence": "urgenza media · effort 1" }
  ],
  "recommendedIndex": 0,
  "allowFreeText": false,
  "proposals": [
    {
      "backlogItemId": "6a155c3a-1111-4222-8333-444455556666",
      "title": "Add a CSV export to the order history",
      "urgency": "high",
      "effort": 2
    },
    {
      "backlogItemId": "8931d96d-1111-4222-8333-444455556666",
      "title": "Status filter on the order list",
      "urgency": "medium",
      "effort": 1
    }
  ]
}
```
