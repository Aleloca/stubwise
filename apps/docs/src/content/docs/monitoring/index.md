---
title: Server monitoring
description: "Self-hosted monitoring of the servers behind your projects: host metrics, Docker/PM2 service discovery, explicit checks, alerts in the inbox, Claude's read-only diagnosis and fixes that run only after a person approves them."
---

Stubwise can monitor the **servers that keep your projects up** without any
third-party service. A small **Docker agent** runs on each host, collects
metrics and service state, and **pushes** them to Stubwise. The app shows
them in each project's **Servers** section and, for the whole instance, in
**Administration → Servers**.

## What it does

- **Host metrics** — CPU and load, memory, disk usage per mount, and network
  throughput, sampled every 30 seconds by default (**Report every (seconds)**,
  10 to 300, in the server's settings).
- **Service discovery** — the agent lists **Docker containers** (through the
  Docker socket) and **PM2 apps** (by scanning `/proc`), each with its state,
  CPU, memory, restarts and image, with no configuration.
- **Checks** you define: **HTTP** (up on 2xx/3xx), **TCP** (connect),
  **Process** (a match in the process list), **PostgreSQL** and **MySQL**
  (connections, transactions per second, cache hit ratio, database sizes).
- **Alerts** — when a threshold is crossed for long enough, a check goes down
  or the agent stops reporting.
- **Claude's diagnosis** — on an alert, Claude looks into the server with
  read-only access and writes what it finds in a task.
- **Fixes** — from that task, a fix limited to a few container actions, which
  runs only after a person approves its plan.

Data flows **one way**: the agent pushes to Stubwise over HTTPS, and the
monitored host **never opens an inbound port**. It authenticates with a
**per-server key**, shown once when it is created and stored hashed.

## Servers and projects

A server has a code like `SRV-3`, and it **joins a project through the
project's environments**: in **Project → Releases → Environments** an
environment names the server it runs on, for the whole project or for one
repository (see [Releases](/docs/app/releases/#environments)). A database host
shared by several projects appears in each of them, and each row says in which
environment, and of which project, the server is used.

- **Project → Servers** (`https://DOMAIN/#/p/ACQ/servers`) lists the project's
  servers grouped by health — **Needs attention**, **Running fine**, **Waiting
  for the agent** — each with two sentences: its health (**Not responding ·
  since 14:02**) and who is working on it (**Claude is looking into it**,
  **Diagnosis ready**, **Fix running**). You see the servers of the projects
  you're in.
- **Administration → Servers** (`#/admin/servers`) lists every server of the
  instance, including the ones **Not in any project**, for people with
  `monitor.manage`.

A server opens at `#/p/ACQ/servers/SRV-3` (or `#/admin/servers/SRV-3`).

## Adding a server

Creating servers needs the instance permission `monitor.manage`.

- From a project: **Project → Servers → New server**. Give it a **Name** and
  choose the **Environment** it joins (linking it needs `environments.manage`
  in that project too). If every environment already has a server, add an
  environment in **Releases → Environments** first.
- From **Administration → Servers → New server**: the server starts without a
  project; link it to an environment later.

Stubwise then shows the **Agent key** (**"This key is shown only now."**) and
the command to **Install the agent on the server**, with the key filled in.
Copy it before pressing **Done**. **Let the agent run fix actions** adds to the
command what the agent needs to run [fixes](#fixes). Follow
[Installing the agent](/docs/monitoring/agent-install/).

## A server's page

The page opens with **Now**: the health in words (**In trouble since 14:02**,
**Back to normal at 15:10 · after 1 h 8 min**) and **Why** (**Memory at 94%,
above 90% for 12 minutes**, **Check "api" is down**, **The agent hasn't
reported since 14:02**), with Claude's work on it. Then, in order:

- **Charts** — CPU, memory, disk, load and network over `1h`, `24h`, `7d`,
  `30d` and `90d`, with the alert threshold drawn and the episodes marked on
  the time axis; select a check to see its response time.
- **Services** — the discovered containers and PM2 apps, with a filter.
- **Disks** — usage per mount.
- **Checks** — **Add check** (**Name**, **Type**, **Target**, **Check every
  (seconds)** from 10 to 3600), **Pause**, **Resume**, **Edit**, **Delete**. A
  target with a password (a database URL, an HTTP URL with `user:pass@`) shows
  it masked, and saving a new one asks you to confirm your second factor.
- **SSH access** — see [Claude's diagnosis](#claudes-diagnosis).
- **Thresholds** — CPU, memory and disk: **An alert starts when memory stays
  above 90% for at least 5 minutes**. Leave a percentage empty to turn that
  alert off.
- **Settings** — **Name**, **Report every (seconds)**, **Regenerate key**
  (the agent stops reporting until you update it with the new key) and
  **Delete server** (it leaves every environment, its history is deleted, and
  its code isn't used again; not while Claude is working on it).

Everyone who sees the server reads all of it; checks, thresholds and settings
are changed by people with `monitor.manage`.

## Alerts

An alert fires **once** when the server enters trouble and again when it's
**back to normal**, never repeating while the condition holds. It arrives in
the inbox of the people in the server's projects who follow it, as **Server in
trouble**, **Server not responding** or **Server back to normal** (see
[Preferences → Notifications](/docs/notifications/)).

Only a server used by a **production** environment raises alerts and gets
Claude's analysis. One used only by staging says so: **"Staging only: no
alerts, no analysis"**.

## Claude's diagnosis

When a production server raises an alert, Claude looks into it and opens a
task in the project the problem comes from, with a **Server** section: the
episode, the diagnosis and a suggested fix. It works with **read-only
access**:

- through the monitoring agent (container state and logs);
- through an optional **read-only SSH access**: a `stubwise-read` user with no
  sudo and not in the docker group, which reads processes, disk, memory, load,
  listening ports, failed services and, if it's in `systemd-journal` or `adm`,
  the errors in the system journal.

The SSH access is set up from the server's **SSH access** part by people with
`servers.ssh.manage`: **Link SSH access** (Stubwise creates a key pair; the
private key is encrypted and never shown), run the command it gives as root on
the server, then **Verify**. If the user turns out to have sudo or to be in
the docker group, the access stays **off** until a verification passes. **Regenerate
key…** and **Revoke access…** are in the same menu; revoking makes Stubwise
forget the key, and **Show removal command** gives the command that removes
the user. Without SSH access Claude still looks, without the SSH reads.

When several projects use the server, Claude has to name which one the problem
comes from, using the containers picked for each environment; if it can't
tell, no task is opened and the page says why.

People with `servers.operate` in a project (a permission no preset contains,
given person by person) can also **Ask Claude to look into it** from the
server's page, without waiting for an alert.

The analysis can be turned off and limited (minutes, cost, SSH reads, agent
reads per analysis) in **Administration → AI → Budget & language**, under
**Server analysis**, and it counts towards the monthly AI budget. Off, alerts
still arrive but Claude doesn't look into them.

## Fixes

From the task's **Server** section, someone with `servers.operate` can
**Start fix on the server**. Claude writes a **plan** made only of allowed
actions — restart, stop or start a container, free up space (unused images,
build cache, stopped containers) — and **nothing runs until someone with
`plans.approve` in the project approves it**, even when it's the same person
who started it. Then the monitoring agent runs the steps one at a time, and a
check after the fix says whether it **resolved** the problem. Every command is
in the task's log (**Commands on SRV-3**), marked as a read or as a change.

The agent runs a fix only if it was installed with **Let the agent run fix
actions**: it then accepts only commands signed by your Stubwise instance, for
its own server and the containers it reports. Fixes never use the SSH access.

:::note[Not a deploy]
A fix restarts, stops or starts what is already on the server, or frees
space. A plan that would release something — a pull, an image update, a
deploy — must be rejected: releases go through
[Releases](/docs/app/releases/), where the only action is the merge.
:::

## Retention

Fine-grained samples are kept for **48 hours**. Beyond that they're rolled up
into **5-minute** aggregates (average and maximum) kept for **90 days**, so
the long-range charts stay fast while recent history stays detailed.
