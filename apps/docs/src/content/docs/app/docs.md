---
title: Docs
description: "A project's documentation: technical, functional and product pages generated from its repositories and kept up to date every night, the product pages your team writes, and a chat that answers from them."
---

**Docs** is a section of every project that uses it (**Project → Docs**,
`https://DOMAIN/#/p/ACQ/docs`). It holds two kinds of material:

- **Code** — one space per repository, with pages Claude **generates from the
  source code** and keeps up to date with the commits, plus the manual pages
  your team adds.
- **Product** — pages your team **writes**: what the product must do, its
  screens, the decisions taken with the client, the phases.

Every page has a **code** like `ACQ-D12`: it stays the same if the page's title
or address change, so you can paste it into a chat or a task. Click the code at
the top of a page to copy its link.

## Who sees what

Reading the docs needs `docs.view` in the project; writing manual and product
pages needs `docs.edit` (shown in the app as **Edit docs**); starting or
resuming a generation needs `docs.generate`. Without `docs.view` the section
says **"You can't see this project's docs"**, without titles or counts. A page
you can't read and a page that doesn't exist look the same: **"This page
doesn't exist or you can't see it"**.

If the project doesn't use Docs, the section says **"Docs isn't turned on for
ACQ"**. Someone with `project.settings.manage` can press **Turn on Docs** there
(or turn the module on in **Project → Settings → General**).

## The Docs home

`#/p/<code>/docs` shows, at a glance:

- **Start here** — the project brief and the index of the main repository;
- **Product** — the product space, with its page count and last update;
- **Code** — one row per repository space, with its page count and how fresh
  its documentation is (**Generated … at …**, **Manual pages only**, **Not
  generated yet**, **Paused: usage limit**…);
- **Decisions** — the latest entries of the project's decision register, with
  **See the whole register** (it lives in the
  [Overview](/docs/app/overview/));
- **What's new** — the latest release notes of every repository.

On the right sits the project chat (see [Asking the docs](#asking-the-docs)).

A project with no repositories says **"No repository has documentation yet"**;
someone with `repos.manage` gets **Add a repository**, which leads to
[the repository settings](/docs/projects/repositories/).

## A repository's space

`#/p/<code>/docs/<repository>` opens a repository's space. The bar at the top
has **Index**, **Brief**, **Release notes**, **Graph**, **Search** and
**Chat**; **Pages** (⌘\\) shows or hides the page list on the left.

- **Index** — the brief in short, **Start here**, one row per category with
  its count, **What's new**, **Recently updated** and **Most read** (counted
  from page views).
- **The page list** — four groups, **Technical**, **Functional**, **Product
  overview** and **Manual**, each a nested tree you can expand to any depth
  (**Expand all** / **Collapse all**). The **⋯** of a group offers **Download
  as .zip** with the pages of that category. At the bottom of the list sits
  the generation panel.
- **A page** — above the title, its code and category; under it, what it
  documents (**Documents** `src/…`), the commit it was **Generated at**, and
  the date it was **Updated**, or **Manual page**. At the end, **Linked
  pages**: **Implements**, **Implemented by** and **Related**.

### Pages say when the code changed after them

If commits that reached the default branch after a page's last update touched
its files, the page shows **"3 commits since this page was updated"**, with
those commits and their summaries. The notice goes away once the nightly run
has updated the page; a page that kept failing keeps it until an update
succeeds or a full regeneration replaces it. **Hide for this session** hides
it only for you, until you reload.

## What Claude generates

Generation runs **read-only** on the repository: the agents analyze the code
in an ephemeral worktree, and never write, commit or push.

An agent first **orients itself** in the repository — the frameworks in use,
the folders that matter and the ones that are noise (build output, generated
code, vendored dependencies, fixtures), which are excluded — and writes a
**project brief**. Then it **explores recursively**: each area is broken into
sub-areas, as deep as the area's importance warrants. A central, complex part
of the code grows a deep sub-tree, a thin one stays shallow; there is nothing
to configure.

The pages come in three classes:

- **Technical** — organized by **code structure** (architecture → areas →
  modules): how the system is built. For developers; internal.
- **Functional** — organized by **capability**, in non-technical language:
  what the product can do. For business and product people; internal.
- **Product overview** — one **end-user guide per public surface** of the
  product, in the second person, with the real names and addresses of the
  interface. This is the class you can show outside the team, for example
  through the [customer service widget](/docs/integrations/widget/).

Technical and functional pages are **cross-linked**: **Implements /
Implemented by** connects a capability to the technical pages whose code
implements it, and **Related** points to pages that are semantically close.

### The brief

**Brief** shows the project brief of the current generation, read-only:
**Identity**, **Actors**, **Surfaces** (each UI or API, internal or public),
**Glossary**, **Business invariants**, **User journeys** and **Existing
sources**. The glossary and the invariants keep the terminology consistent
across pages; the public surfaces decide which product guides are written, and
the journeys which how-to guides each one gets.

### Product guides

For each public surface the brief lists, Stubwise writes a landing page, one
how-to guide per relevant user journey (Goal → Prerequisites → numbered Steps
→ Expected result → Common issues) and an FAQ built from the limits in the
functional pages. Every actionable step names the **navigation path** — menu,
item, button and, where there is one, the address. A guide that comes back
without enough of them is written again once and otherwise dropped, so a
published guide can actually be followed.

Product guides follow the **user journeys**, not individual source files:
they are refreshed on a **full regeneration**, not by the nightly updates.

### Confidentiality

Product guides must never leak business secrets. Two automatic stages guard
them:

1. **Detection.** While writing the brief, the agent flags **confidential
   facts** on its own — margins, pricing, wholesale costs, rates, confidential
   suppliers or competitors, admin-only surfaces — each with why it is
   confidential, where it is in the code and how it must not appear.
2. **Fail-closed verification.** Every product page is audited by a separate
   agent against those facts **before** it is published. A page that states
   or lets a reader infer a confidential fact is rewritten once and audited
   again; if it still fails, or the check can't be completed, the page is
   **excluded** rather than published.

The brief lists both under **Confidential facts** ("Shown for audit; these
never reach the public docs.") and **Excluded pages**, with the reason. The
same check guards a product page refreshed at night: a body that fails is
discarded and the verified page stays.

:::caution[Confidentiality detection is best-effort]
The detector is a strong safety net, not a guarantee. For a product with real
business secrets, review the confidential facts and the published product
guides before you expose them, for example through the widget.
:::

## Generating and the generation panel

The first generation is started by hand: in a space that was never generated,
someone with `docs.generate` presses **Generate documentation** (others read
**"Ask a maintainer to generate it."**). The worker clones the repository into
an ephemeral worktree, builds the trees, resolves the links between pages, and
indexes the result for search.

The panel at the bottom of the page list shows the last generation —
**Last generated**, **Commit**, **Cost**, **Provider** — and its state:
**Waiting in line**, **Writing pages… 14 of ~38**, **Generation failed** (with
**Retry**), **On hold** with the reason (for example the monthly budget), or
**Paused: usage limit**. Regenerating replaces the generated pages; manual
pages are never touched.

### Pause on usage limit

A long generation can hit the AI provider's usage limit. The work done so far
is not lost: the page that hit the limit goes back to the queue, the
generation becomes **Paused: usage limit** and **resumes on its own** from
where it stopped. The panel says around when (**Resumes around …**), and
someone with `docs.generate` can press **Resume now** when they know the limit
has already reset.

The resume is driven by a worker poller (every `LIMIT_RESUME_POLL_MINUTES`,
default 5; `0` turns it off). For `account` providers with a fresh usage
snapshot, it resumes when the session usage drops below
`LIMIT_RESUME_HEADROOM_PERCENT` (default 95) and the weekly window isn't
exhausted; for `api_key` providers, or with a stale snapshot, it resumes after
`LIMIT_RESUME_API_KEY_COOLDOWN_MINUTES` (default 60). See the
[configuration reference](/docs/reference/configuration/).

:::caution[Don't restart the worker during a pause]
A paused generation survives the wait, but **not a worker restart**: its
worktree lives in the worker's memory, so after a restart it fails cleanly
(**worker restarted**) and must be started again. Restart the worker when no
generation is running **or paused**.
:::

To hear about it, turn on **Docs paused, or the nightly run needs attention**
in [Preferences → Notifications](/docs/notifications/).

## Docs updated every night

Beyond the full generation, Stubwise keeps a space up to date every night
without analyzing the whole project again. Turn on **Docs updated every
night** in **Project → Settings → Automations** (`project.settings.manage`).
At `NIGHTLY_START` (default `02:00`, Europe/Rome) the worker goes through the
repositories of every project that has it on, taking turns between them:

- Every new commit gets a short **summary**, written once and never redone
  (commits that only touch lockfiles, docs/plans folders or generated or
  vendored code get a fixed one, without the model). The same summaries feed
  the project's daily report.
- The commits that reached the default branch since the last note become a
  **release note** (**Release notes** in the space, and **What's new**),
  linked to the pages it touches. A merged branch counts too, even if its
  commits are older. **Significant only** hides the minor notes.
- The pages whose source files those commits touched, or that the note names,
  are **updated in place**: each run reads only the changed files and either
  rewrites the affected sections or answers "no change".
- Each **new area** no page covers yet gets a **new page**.

There is no cap on the number of pages: the brake is the accounts' usage
threshold. When a repository's plan for the night is unusually large
(`NIGHTLY_ALERT_RUNS`) it still runs in full, and maintainers get an inbox
card with the numbers.

The work is a **queue**: a usage limit, a worker restart or an error never
loses anything, and the next night picks up where it stopped. A page that
fails is retried the next night; after **three nights** it goes to the
maintainers' inbox (**Docs need attention**) and the rest of the space moves
on without it.

With the switch off, the Docs say so: **"The nightly update is off for ACQ:
pages don't change with new commits, and no release notes are written."** The
nightly run only sees commits Stubwise hears about, so the repository's
webhook must be configured (see [Repositories](/docs/projects/repositories/)).

## Manual pages

In a repository's space, someone with `docs.edit` can press **New manual
page**: **Title**, an optional **Slug** (made from the title if left empty;
the form shows where the page will be), and a Markdown **Body** with **Write**
and **Preview**, then **Save page**. A page's address can't change after it's
created, and a few slugs are reserved for the views of the space. Manual
pages are first-class pages of the same tree, they **survive
regeneration**, and **Edit** and **⋯ → Delete** appear on them for people
with `docs.edit`. Deleting can't be undone, and links from other pages stop
working.

## The Product space

`#/p/<code>/docs/product` is where the team writes about the product itself.
Everyone with `docs.view` reads it; writing needs `docs.edit` (**"You can read
this page. Editing is for people with Edit docs in ACQ"**).

- **Pages and subpages** — **New page**, then **New subpage** from a page's
  **⋯**. Drag a page by its handle to move it, sideways to change its level;
  from the keyboard use **Rename**, **Move up**, **Move down**, **Indent** and
  **Outdent** in its **⋯** menu. A page with subpages can't be deleted until
  they are moved or deleted.
- **The editor** — text, tables, images, Drive files, decisions and screen
  sketches. Several people can write at once: you see who is on the page and
  who is writing in which section.
- **Comments** — select a sentence and choose **Comment**. Type `@` to
  mention someone who can read the docs: they get an inbox card. Threads can
  be **Resolve**d and reopened.
- **History** — every change, who made it, before and after.
- **Follow** — follow a page to hear when it changes.
- **Export** — **This page** or **Whole space**, as **PDF** or **Word
  (.docx)**. Comments aren't included.
- **Delete page…** — deletes the page with its comments and history; links to
  its code stop working. It can't be undone.

### Claude in the Product space

- **Write the first version with Claude** — in an empty space, choose what
  Claude reads (**Emails**, **Meetings**, **Pasted text**, **Drive files**)
  and it drafts the pages. It writes only what the sources say clearly;
  anything unclear becomes a question on the sentence. You can **Stop** it
  while it writes. Everyone who reads the project's docs will read what
  Claude writes from those sources (the emails themselves stay visible only to
  the people who received them). A banner on the pages offers **Accept** or
  **Undo the first version**, which removes all the pages Claude wrote.
- **Questions** — when a source disagrees with a page, or a task was built
  differently from what the page says, Claude asks on the sentence with
  choices such as **Update it**, **Leave it as is** or **Open a request**.
  Questions also appear in the Home among the things to decide.
- **Its changes are marked** — in the history, Claude's changes say on whose
  behalf they were made, and they can be undone with **Undo** or **Undo
  all**.

## Search

**Search** in a space (and ⌘K anywhere in the app) finds docs pages in the
projects you can read, combining semantic search with full-text search. Inside
a space the search starts scoped to that repository.

## Asking the docs

The **Docs home** has the project chat, and each space a chat for its
repository (**Chat**, ⌘⇧C). Ask in your own words: answers come only from the
pages of that project or repository, and say which page they're from. When the
pages aren't enough, the chat says so instead of inventing an answer. If the
repository has a [code graph](/docs/documentation/code-graph/), the chat also
reads the parts of the code that answer the question.

The chat needs an AI provider with an **API key** (an Anthropic key) on the
instance, set up in **Administration → AI → Providers**. Without one it says
**"Chat isn't available: it needs a provider with an API key."** Generation
and reading work without it.

## Requirements for self-hosting

On top of a standard deploy, the Docs need a **pgvector** Postgres and an
**embedding service**. Both are in the default `docker-compose.yml`; the only
manual step is pulling the embedding model once:

```bash
docker compose exec ollama ollama pull bge-m3
```

| Variable             | Default                  | Notes                                                                    |
| -------------------- | ------------------------ | ------------------------------------------------------------------------ |
| `EMBEDDING_BASE_URL` | `http://ollama:11434/v1` | OpenAI-compatible `/v1/embeddings` base URL. Point it elsewhere for a hosted service. |
| `EMBEDDING_MODEL`    | `bge-m3`                 | Embedding model name.                                                    |
| `EMBEDDING_API_KEY`  | — (unset)                | Optional; sent as a Bearer token when the endpoint needs it.             |

Both the worker and the server read them. The compose file uses the
`pgvector/pgvector:pg17` image; with your own Postgres, make sure the `vector`
extension is available.

:::caution[Model dimension is fixed at 1024]
The vector column has **1024 dimensions** (bge-m3). Any other 1024-dimension
model works; a model with a different dimension needs a database migration.
:::

## A note on cost

The cost of a generation is dominated by the model doing the analysis, not by
the embeddings: with the default self-hosted Ollama they cost no API fees,
only local CPU and RAM. Recursive exploration runs one agent call per area,
so the size of the tree drives the cost. An optional per-generation budget
caps it, and anti-runaway limits bound the depth and the total number of
pages on very large repositories; any truncation is logged. See
[Pipeline configuration](/docs/ai-pipeline/configuration/).
