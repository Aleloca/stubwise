---
title: Agent sessions
description: Watch Claude work live, replay what it did, answer its questions and, with the right permission, write to it while it runs.
---

Every time Claude works on its own — planning a task, fixing it, correcting a
pull request, reviewing one, refining a request, generating Docs — Stubwise
records a **session**: a live transcript of what Claude says and which tools it
uses. You can watch it as it happens and replay it afterwards.

A session is **a unit of work, not a process**. A fix has one session for the
whole job: triage, planning, the pause for approval, the execution and the
self-repair are *phases* of the same transcript (**Triage**, **Plan**,
**Execution**, **Correction**…), separated by markers. A session that stops on
a question and resumes after the answer is still the same session.

## Where to find it

- **Claude → Working now** in the rail: what Claude is doing right now in the
  projects you can see, with what it's doing at this moment. **Claude →
  Finished** keeps the sessions that ended in the last 14 days. You can filter
  by project, type and outcome. See [Claude](/docs/app/working-with-claude/).
- On a **task**, in its **Claude** section: **Open session** opens it in the
  Claude destination, **Follow here** follows it in the Claude panel without
  leaving the task.
- A **notification** of a question from Claude, or of a plan to approve, opens
  the session at that point.

A session tied to a task or a request shows that object at the side.

## What each state means

| State | Meaning |
| --- | --- |
| **Working** | Claude is running, or the job is between two phases. |
| **Waiting for an answer** | Claude asked a question and is parked until someone answers. **Waiting on you** when that someone is you. |
| **Waiting for approval** | The plan is ready and someone with `plans.approve` must decide. |
| **Paused** | The job is parked (provider limit, budget, automation gate, a paused queue) or a Docs generation is paused. |
| **Waiting to start** | Waiting for its turn. Work on one project is serialised. |
| **Done**, **Failed**, **Timed out**, **Stopped** | Over, with its outcome. |

State and outcome are derived by the server every time you look; they are never
guessed by the app.

## Who can write, and on which phases

Anyone who can see the session can **watch** it. **Answering a question** from
Claude is open to the person who asked for the work and to people with
`plans.approve` in the project — the card says who can answer. It works the
same from the session, the task and the notification. Approving or rejecting a
plan needs `plans.approve`.

**Writing to Claude** while it works needs the `agent_sessions.intervene`
permission in the project (Project Leads and Developers have it; Legacy
Members don't), and only on phases where an extra instruction makes sense:

- planning, resuming a plan after an answer,
- execution and self-repair,
- a correction of a pull request.

**Request refinement sessions are the exception.** In a
[refinement session](/docs/app/requests/) anyone with `backlog.edit` in the
project can write, **Stop** the turn and close the session. The session goes
by turns: a message sent while Claude is idle simply starts the next turn, so
it is never "too late".

**PR reviews, Docs generation and the other sessions that run on their own are
watch-only**: their result is a fixed output (a verdict, a document) and a
message would only break it. On those phases, and for anyone who is not
allowed, there is no message box, and a line says why.

Whether you can write is decided by the **server** for each session: if the box
is not there, you cannot use it.

## Send, or Stop and send

The message box has two buttons:

- **Send** puts the message in the queue. Claude reads it when the current
  action finishes.
- **Stop and send** interrupts what Claude is doing right now and then
  delivers the message, so Claude changes direction. An interruption always
  carries a message.

Once delivered, your message is also posted as a **comment on the task** (for
sessions tied to a task). Task comments from people are read by later fix
runs, so the instruction is not lost on a retry.

An intervention never replaces the deliverable of a phase. Claude is reminded
to finish what the phase was asked to produce. If you write while planning or
resuming a plan and the plan comes back without the structure the approval
needs, **the job fails with a clear message** ("The intervention replaced the
plan: rerun it with the instructions") instead of parking a broken plan.

## Why a message can be "not delivered"

Every message shows its status: **Delivering…**, **Delivered** or **Not
delivered**, with the reason. It is never lost silently. A message is not
delivered when:

- the session was no longer active when the message was picked up (it ended, or
  the worker restarted);
- Claude stopped accepting messages. On **plan and plan resume**, the
  deliverable is Claude's answer itself: after its first successful answer it
  is already complete, so a message sent after that point is not delivered and
  no new turn starts. On execution, self-repair and corrections the
  deliverable is the files, so messages stay possible until the phase ends.

In a refinement session a message is also not delivered if the monthly budget
is used up and the author doesn't have `plans.approve`, if the session was
closed before Claude read it, or if you stopped the turn before Claude read it
(use **Resend**).

A message that was absorbed in the middle of a turn is still fine; the limit is
only about writing *after* the answer is complete. If your message was not
delivered, use **Relaunch with instructions** in the task's **Claude** section.

## Privacy and retention

- Sessions of **email classification** are visible only to the **owner of the
  mailbox**, never to admins, like the rest of that person's mail.
- Secrets are **masked** in the transcript on a best-effort basis: the values
  of the project's environment files and the provider credential are replaced
  by `•••` wherever they appear verbatim. A derived, encoded or split value is
  not caught, and very short values are left alone. Treat it as a safety net,
  not a guarantee: do not paste secrets to Claude.
- Sessions are kept for **14 days** from their last activity, then deleted with
  their events and messages. A session of an email also goes when the email does.
