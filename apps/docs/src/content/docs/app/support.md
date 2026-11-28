---
title: Support
description: "The conversations your customers have with the project's widget, and your collaborators' requests from Claude Code: what they asked, what came of it, and the widgets themselves."
---

**Support** is a section of the project (**Project → Support**,
`https://DOMAIN/#/p/ACQ/support`). It collects two kinds of conversation:

- **Widget** — your customers talking to the project's
  [customer service widget](/docs/integrations/widget/) on your site;
- **Claude Code** — a collaborator of the team who asked for something
  through [Stubwise in Claude Code](/docs/integrations/claude-code-mcp/).

Each conversation has a code like `ACQ-S12` and its own address,
`#/p/ACQ/support/ACQ-S12`. Everyone who can see the project reads Support.

:::note[The team never writes to a widget customer]
On the widget, it's the assistant who talks to the customer, answering from
the project's docs. Your team reads those conversations, but doesn't reply
inside the widget and Stubwise sends the customer no email. What the customer
can follow is the status of their request (see
[Show customers their requests](/docs/integrations/widget-customer-requests/)).
:::

## The list

The conversations are grouped by state, the ones to look at first on top:

- **Not concluded** — the assistant didn't settle it and the customer still
  needs something, with no request yet: it waits on the team;
- **In triage** — the assistant is still talking with the customer;
- **Request open** — the conversation produced a request or a task;
- **Answered** — the widget's answer was enough.

The state is derived, never set by hand. When a conversation without a request
stays silent for 15 minutes, a check of the worker judges it: **Answered** if
the assistant's answer was enough, **Not concluded** otherwise. A new message
from the customer puts it back **In triage**. A conversation that produced a
request is closed: if the customer writes again, the messages go into a new
conversation, linked to the old one (**Follow-up of** / **Continued in**).

**Search conversations** looks through the code, the customer's name, the last message and the request; **Channel**
filters **Widget** or **Claude Code**. ⌘K also finds a conversation by code or
by customer.

## A conversation

The detail shows the channel (**Widget · Acquaviva site**), when it started,
the customer, and whether the customer is a **Verified customer** or
**Declared by the site** (see
[Show customers their requests](/docs/integrations/widget-customer-requests/)).
Then:

- **Request** — what came of it. With a request, its code and **The customer
  sees:** the status in their words (**Received**, **In evaluation**,
  **Planned**, **In progress**, **Released**, **We're not going ahead**). A
  task appears under **Task**. Without one, a sentence says why (**No request
  yet · the assistant is still asking**, **No request · the customer still
  needs something**, **No request · the widget's answer was enough**).
- **Conversation** — the messages of the customer, of the **Assistant
  (triage)** and, on the Claude Code channel, of the **Team**.
- **Customer preview** — exactly what the customer sees right now: the status
  of the request and the messages. **"Internal comments, names, estimates and
  drafts are never shown."**

### What you can do

These need `support.manage` in the project (the Project Lead, Developer and
Legacy Member presets have it; Contributor and Viewer read):

- **Not concluded** — on an **Answered** conversation that isn't really
  settled: it goes back to the team.
- **Open the request** — on a **Not concluded** conversation, also with
  `backlog.create`: a dialog with **Project**, **Title** and **Description**
  creates a request in [Requests](/docs/app/requests/), with the conversation
  attached. From then on the request carries **Where it comes from** (**From
  the widget** or **From Claude Code**) and the conversation can be shown from
  it.
- **Reply** — only on the **Claude Code** channel: **Reply to Luca Riva · in
  Claude Code**, then **Send**. You have five seconds to **Undo**. The
  collaborator reads it the next time they ask Claude Code about their
  requests.

## Widgets

The **Widgets** view (`#/p/ACQ/support?view=widgets`) lists the project's
widgets, on or off, with their conversation count. It's there for people with
`widget.manage`: they create a widget with **New widget** and change one with
**Edit**. How to configure and install a widget is in
[Customer service widget](/docs/integrations/widget/).

A project with no conversations yet says so, and offers **Set up a widget** to
people who can.

## Alerts

**New request** (when a request is opened, by a customer or a colleague) is
among the Support alerts in
[Preferences → Notifications](/docs/notifications/). The Home block **Customers
waiting** is about your mailboxes, not Support: see
[Mail and calendar](/docs/app/mail-calendar/).
