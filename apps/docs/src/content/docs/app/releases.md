---
title: Releases
description: "A project's open pull requests, what Claude found in them, the merge — the one release action Stubwise takes — and what happened after it, environment by environment."
---

**Releases** is a section of the project (**Project → Releases**,
`https://DOMAIN/#/p/ACQ/releases`). It answers three questions: what is ready
to release, how to release it, and whether it reached production.

:::note[Stubwise merges, the pipeline releases]
The only release action in Stubwise is **merging a pull request that is
already open**. Stubwise never deploys, never re-runs a pipeline, never
promotes a build: what happens after the merge is your CI and your
infrastructure, and Stubwise only follows it. On a failed release the page
says it plainly: **"Stubwise doesn't re-run pipelines. Fix the cause, merge the
fix: it becomes a new release."**
:::

The page scrolls through four parts: **Needs attention** (only when there's
something), **Pull requests**, **Releases** and **Environments**. A long part
is cut short and opens in full with **Show all N** (`?view=prs`,
`?view=releases`, `?view=environments`). A project without repositories says
there's nothing to release.

## Needs attention

At the top, only when it applies: a release that **failed** and has no task
fixing it yet, or a pull request **you** opened on which Claude pushed a
correction you haven't seen. Each line has its actions right there (**Fix it
with Claude**, **Ask Claude to explain**, **Set to analysis only**).

## Pull requests

Every open pull request on the project's repositories, **whatever its
origin**: one opened by Claude and one a colleague opened on GitHub or
Bitbucket get the same row, and only the author (and the linked task, if any)
tells them apart. Filter by **Repository**, **Author** and **State**.

The list has two groups:

- **Ready to release** — the release queue, with **Release** on the right for
  people who can merge;
- **Not ready yet** — with the reason in words: **checks failing**, **checks
  running**, **conflicts with main**, Claude's open problems…

Each row says, in one line, its risk, what Claude's analysis found and the
state of the checks:

- **Risk** — a fixed rule, not a judgement, for the pull requests Stubwise
  opened: **High risk** if the change touches a migration, an environment or
  secrets file, a lockfile, or CI/deploy configuration; **Medium risk** if it
  spans more than one repository; **Low risk** otherwise.
- **Claude's analysis** — **Analysing**, **No problems**, **3 problems**,
  **Claude is fixing**, **Fixed by Claude**, **Analysis only**, **Analysis
  off**… See [Automation](/docs/ai-pipeline/automation/) for the review and
  the correction loop.
- **Checks** — what the provider reports for the pull request's CI **right
  now** (**checks passing**, **checks failing**, **checks running**, **checks
  unreadable**), read live. Stubwise's own review status isn't counted here.
- **on staging** — the pull request's commit is what the agent on a linked
  `staging` server reports as running. The check is conservative: the two
  commit ids must be the same commit (one may abbreviate the other, never
  below 7 characters), and a missing badge means "not known to be there", not
  "not there".

### The pull request panel

Clicking a row opens its panel on the side (`?pr=<id>`, so the link can be
shared): **Author**, **Branch**, **Task**, **State**, **Opened**, then
**Claude's analysis** with its **Problems**, the **Corrections** Claude pushed
(each with its commit and why; a correction overtaken by a push from someone
else is **discarded** and doesn't count), and the **Actions**:

- **What should change** → **Send to Claude** asks Claude for a correction,
  which it makes in a new session of the linked task. It needs
  `corrections.request` (on a colleague's pull request also `prs.adopt`).
  Past the project's correction limit, only someone with `plans.approve` can
  ask for more.
- **Analysis only** — Claude keeps analysing but stops pushing to this pull
  request's branch; a correction in progress stops before pushing. On a
  colleague's pull request it needs `prs.adopt`.
- **Release notes** — what changes for the people who use it, one line per
  task, shown in the release after the merge. Writing them needs
  `release.merge` or `tickets.edit`.
- **Open on GitHub** / **Open on Bitbucket**.

Claude never pushes to a fork, to a protected branch, to the default or
release branch, or to a branch that belongs to another task; the row says
which (**Claude can't fix this: it comes from a fork**).

What Claude does with colleagues' pull requests is set per repository in
**Project → Settings → Repositories**, under **Colleagues' pull requests**:
**Analysis and fixes**, **Analysis only** or **Off** (no analysis: they still
appear here, without Claude's notes). Pull requests opened by Stubwise always
follow the project's review settings.

### Releasing (the merge)

**Release** asks for a second step before doing anything: **"Merge #212 into
main? The pipeline will release it; Stubwise only follows it."** →
**Confirm merge**. Stubwise then merges the pull request through the
provider's API, exactly as merging it by hand on GitHub or Bitbucket would;
the webhook that closes the task and notifies people fires the same way
whichever way the merge came.

Merging needs `release.merge` in the project. Without it the group says
**"Someone who can release in ACQ can merge it."** The server checks the
permission on every request: a merge attempted without it is refused, and
nothing is merged.

A merge can fail cleanly, each case with its own message: the pull request
isn't open any more, the checks are failing, the checks couldn't be read, the
provider refused the merge (conflicts or branch rules), or the git account
saved for the project can't merge it.

## Releases

A **release** is every step forward of the release branch: a pull request
merged into it, or commits **pushed directly** to it. Each one has a code
(`ACQ-V7`) and its own page, `https://DOMAIN/#/p/ACQ/releases/ACQ-V7`, with
who merged or pushed and when.

Its status is **derived**, never set by hand:

- with a pipeline, from the CI runs the merge commit (or the last pushed
  commit) started on the release branch: **In progress**, **Succeeded** or **Failed**, with the run and the
  step that failed (**Failed at "Run migrations" in "Deploy prod"**);
- with no pipeline run within **30 minutes** of the merge, Stubwise follows
  the production server instead: **In production** once the agent there
  reports the merged commit, **Not in production yet** until then;
- **Status unavailable** when there is nothing to follow (no production
  environment, or no server linked to it for that repository), **Status
  unknown** when the CI runs couldn't be read.

Which runs count is set per repository in **Project → Settings →
Repositories**: **Release pipeline** (**Automatic**: every run started by the
merge commit on the release branch; or **Only these** workflow or pipeline
names) and the **Release branch**.

The page shows the **Runs** with their duration, and the log of the failed
one: the last lines first, **Show all**, **Find in log**, **Copy**. The log is
visible to people who can see the project's code (`repos.view`).

On a failed release:

- **Fix it with Claude** opens a bug task with the run's error attached (the
  failed step, the last 40 lines of the log and the link to the run), and,
  for someone who can start Claude, starts it. Claude writes a plan first,
  approved by someone with `plans.approve`. If a task is already fixing that
  release, your note is added to it as a comment.
- **Ask Claude to explain** opens a conversation with Claude about why it
  failed.

A failed release always alerts whoever did the merge. The other release alerts
(**Release merged**, **Release succeeded**, **Release failed**) are in
[Preferences → Notifications](/docs/notifications/).

### Releases from direct pushes

Teams that push straight to the release branch get releases too, without
pull requests:

- pushes close together make **one** release: each push within **60 minutes**
  of the previous one joins the release still open, up to **4 hours** from
  its first push. A push that fixes a broken build therefore turns the same
  release from failed to succeeded;
- a release stops collecting pushes as soon as someone acts on it — it's seen
  in production, someone asks Claude to fix it — or a pull request is merged
  into the same branch;
- the release shows **Direct push** instead of a pull request number, who
  pushed, and **See the changes**, the comparison on GitHub or Bitbucket;
- a **force push** starts a new release marked **History rewritten**;
- the merge of a pull request also arrives as a push: Stubwise waits a couple
  of minutes for the merge and counts it once, as the pull request's release.

CI, production and **Fix it with Claude** work the same as for a merged pull
request. **Request changes** stays on pull requests: a direct push has none
to correct.

### The release note

Every release gets its own **note**, written during the night from the
commit summaries Stubwise already makes — never from the code, and never
again once written. It says what changed for the people who use the product,
which documentation pages it touches (**Pages touched**), and whether it is
**significant**. Until the night it reads **Note coming tonight**; while
pushes are still being grouped, it says the note will cover them all.

- With **Docs updated every night** on (see [Docs](/docs/app/docs/)), one run
  of the AI writes the notes of all of a repository's releases of the day.
- With it off, the note is a plain list of the commit subjects, with no AI.
- A release that only touches maintenance files (dependencies, docs, build
  files) gets **Maintenance only**, with no AI either.

A pull request's own **Release notes**, written by a person, stay above the
note.

### One list, with the history

Releases are **one list**, newest first, below the open pull requests. The
release notes written before releases had their own — when they lived in the
Docs — sit in the same list by date, marked as **history**: they have no
status, no CI and no production, and open read-only. The section shows the
latest ten; **Show all releases and notes** opens the whole list, with a
**Repository** filter, a search that also looks inside the notes, and
**Significant only**, which hides minor notes and releases whose note is
minor; **Load more** goes further back. Notes are found from ⌘K and the
project chat too. An old link to the separate history view
(`…/releases?view=history`) opens the whole list.

## Environments

The **Environments** part is the project's record of where it runs: a
**Name**, a **Type** (**Test**, **Staging** or **Production**), an optional
**URL** and the **Server** — a [monitored server](/docs/monitoring/) by its
code, like `SRV-3`, for the whole project or, under **By repository**, a
different one for a repository that runs elsewhere. A project has at most one
production environment, and the type of an environment can't change after it
is created.

Everyone in the project reads the environments; adding, editing and deleting
them needs `environments.manage`. Linking a server is how a server joins a
project (see [Servers](/docs/monitoring/)), so removing the last environment
of a server takes it out of the project.

The **test** environment exists from the moment the project does and can't be
deleted. It is the only one whose environment files the automated pipeline
ever uses, when it runs the tests in a worktree; variables of `staging` and
`production` are kept for people to read and compare, never for the pipeline.
That is enforced by the pipeline's code, which only knows how to ask for
`test`.

For a server shared by several projects, **Containers on SRV-3** lets you pick
which containers belong to the environment: Claude uses them to tell which
project a problem on the server comes from, and a server fix only touches
them. With none picked, the container named like the environment counts.

An environment linked to a server shows what that server's agent reports as
running (**runs a1b2c3d**). It only **reads**: a missing or different commit
means Stubwise doesn't know, never that something is wrong, and nothing in this
section starts, restarts or deploys anything.

## Elsewhere in the app

- The **Releases** block of the [Home](/docs/app/home/) and the project
  column (the count of open pull requests; a dot when a failed release of
  yours has no fix yet).
- ⌘K finds a release by code or title.
- Claude can explain a release in a conversation, but never merges: see
  [Claude](/docs/app/working-with-claude/).
