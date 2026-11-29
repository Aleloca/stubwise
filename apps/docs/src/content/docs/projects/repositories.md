---
title: Repositories
description: "Connect a git repository to a project: git accounts, the add wizard, the repository's details, its webhook, environment files and release settings, and repositories left without a project."
---

A project's **repositories** are the code Claude works on and the Docs are
written from. A project can have several. They live in
**Project → Settings → Repositories** (`https://DOMAIN/#/p/ACQ/settings/repositories`):
you see them with `repos.view` and change them with `repos.manage`.

## Git accounts come first

Stubwise reads and writes a repository through a **git account** of the
instance: the credentials (a token) for GitHub or Bitbucket. One account can
serve many projects. They are managed in **Administration → Git accounts**:

- **New account** — **Platform**, **Name**, the **Token** and, for Bitbucket,
  the **Workspace** slug (Bitbucket needs it to list repositories). After
  saving, use **Validate** to check it.
- **Replace token…** — work already running finishes with the old one.
- **Make default reviewer** — the account that reviews Claude's pull requests
  on that platform for repositories that don't have a review account of their
  own.
- **Delete…** — only when no repository uses it; otherwise the dialog lists
  the repositories to move to another account first.

Each account says which repositories use it. Seeing the list needs
`git_accounts.view` (the User preset has it); changing it needs
`git_accounts.manage`. Tokens are encrypted at rest and never shown again.
Which scopes each token needs is in [Automation](/docs/ai-pipeline/automation/).

## Adding a repository

**Add repository** opens a wizard in four steps. It needs `repos.manage` in the
project **and** `git_accounts.manage`, because adding a repository means
choosing one of the instance's git accounts.

1. **Git account** — choose one. An account whose last check failed says so.
2. **Repository** — the repositories that account can see, with their default
   branch. If one is missing, the account can't see it: check its access. You
   also choose its **Name in Stubwise**, which appears in the Docs addresses
   (`/docs/ACQ/<name>`): no spaces or `/`, unique in the project.
3. **Branch** — Claude starts from this branch and opens its pull requests
   against it.
4. **Access** — **Verify access**: Stubwise checks that the account can read
   and write the repository on that branch. It has to work before **Create**.

After creating it, configure its webhook (below) so Stubwise hears about new
commits.

## The repository's page

Clicking a repository opens its page. Without `repos.manage` the fields are
shown as text.

**Details**:

- **Name** and **Address** (an https address);
- **Default branch** — read from the platform: Stubwise doesn't change it;
- **Git account** and **Review account** — the account that reviews Claude's
  pull requests must differ from the one that writes them (it can be the
  **Default reviewer**). Changing either needs `git_accounts.manage` too;
- **Test command** and **Install command** — leave them empty to detect them
  from the lockfile;
- **Code graph** — **On** lets chats find the code that answers a question;
  it's rebuilt after each push (see [Code graph](/docs/documentation/code-graph/));
- **Protected branches** — Claude never pushes to these. One per line; end a
  line with `/*` for every branch that starts the same way, like `release/*`.

If a save goes through with a problem (for example Stubwise can't read who the
main account is, or the default reviewer fails its checks), the page says what
to check.

**Webhook**: **Configured**, **Not configured** or failed. Without it Stubwise
doesn't hear about new commits, so the nightly Docs, the daily reports and the
code graph don't see them. **Configure automatically** sets the address and
the secret on the platform for you (the git account must be able to manage
webhooks). To set it up by hand, the address and secret are in
**Settings → Integration**.

**Environment files**: the files written into Claude's working copy before
install and tests, per environment (**Test**, **Staging**, **Production**).
Only the **Test** files reach Claude; staging and production values are kept so
you can replace them, never shown and never used automatically. They are
visible only with `repos.manage`, belong to an environment, and so need the
Releases module and at least one environment (in **Releases → Environments**).

- **New file** — a path relative to the repository root, like `.env` or
  `apps/web/.env`.
- **Add variable…** or **Import…** (`KEY=value` lines, `export KEY=value` and
  quoted values work; a name already in the file is replaced).
- Once saved, nobody can read a value again, not even you: you can only
  **Replace…** or **Remove…** it.

Setting, importing, removing and deleting ask you to confirm your identity.
Environment files are never committed by Claude.

**Releases** (with the Releases module): how Claude treats pull requests and
how Stubwise follows releases for this repository — **Colleagues' pull
requests** (**Analysis and fixes**, **Analysis only** or **Off**; pull
requests opened by Stubwise always follow the project's review settings), the
**Release pipeline** (**Automatic** or **Only these** workflow names) and the
**Release branch**. See [Releases](/docs/app/releases/).

## Removing a repository

A repository leaves a project only when the project is deleted. Its address,
git account, commands and protected branches stay; its environment files, Docs
pages and pull requests go.

**Administration → Repositories** lists the repositories of the projects you
can see (open one to change it in its project's settings) and, under **Not in
any project**, the ones left by a deleted project:

- **Link to a project…** — it joins with its address, git account, commands
  and protected branches; its webhook starts not configured and it has no
  environment files. You need `repos.manage` in an active project.
- **Delete…** — only a full admin, for good. Stubwise forgets it; the
  repository on the platform isn't touched.
