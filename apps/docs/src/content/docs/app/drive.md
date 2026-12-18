---
title: Drive
description: Each project's files — uploaded or from Google Drive — with codes, content search, summaries, linked Google folders and who can do what.
---

**Drive** keeps a project's files: files people upload, and references to
Google Drive files and folders. Every file belongs to **one project** and has a
code, like `AUD-F7`, that you can cite anywhere.

There are two ways in:

- the project's **Drive** section (`https://DOMAIN/#/p/AUD/drive`) — the files
  of that project;
- **Drive** on the rail (`https://DOMAIN/#/drive`) — the files of **all your
  projects** together, with a **Project** column. There is no personal Drive:
  this is a combined view, and every file in it lives in a project.

A file has its own link (`?file=AUD-F7`), which opens its detail on any page.
File codes are numbered per project and never reused.

## Who sees what

- **Seeing a project's Drive means being in the project.** Every member sees
  its files, Viewers included. A file in a project you can't see behaves as if
  it didn't exist — in lists, search, codes and links.
- **`drive.upload`** — add files (upload, add from Google, save from Chat).
  Project Lead, Developer and Contributor have it.
- **`drive.manage`** — manage the Drive: delete any uploaded file, link and
  unlink Google folders, hide files, retry reading a file. Project Lead.
- **`drive.history`** — see who opened each file. Project Lead.

The person who added a file can always delete it (or remove it, for a Google
reference). See [Roles and members](/docs/admin/roles-and-members/).

## The list

In `#/drive` the column has **All files**, **Added by me** and **Google**, then
your **Projects** with how many files each has.

Columns: **Code**, **Name**, **Project** (combined view), **Added by**,
**Modified**, **Opens (90 days)**. Sort by **Most used** (opens by everyone in
the last 90 days), **Recent** or **Name**. Filter by **Project**, **Type**
(**Document**, **Spreadsheet**, **Presentation**, **PDF**, **Image**,
**Other**), **Source** (**Uploaded** or **Google**) and **Added by**; people
with `drive.manage` also have **Hidden**. **Clear filters** resets them.

Keyboard: J/K or ↑/↓ to move, Enter for details, Space or ⌘O to open, ⌘C to
copy the link, ⌘⇧U to upload, ⌘F to search, Esc to clear the selection.

## Uploading

**Upload** (⌘⇧U), or drop files anywhere on the page. In a project they go to
that project; in `#/drive` Stubwise asks **Upload to which project?**

- Up to **100 MB** per file.
- Allowed types: images (PNG, JPEG, GIF, WebP, HEIC — not SVG), PDF, text (TXT,
  CSV, Markdown, logs), office documents (Word, Excel, PowerPoint, RTF,
  OpenDocument), archives (ZIP, GZ, TAR, 7Z), audio and video. Other files are
  refused.
- A file with the same name as an existing one is kept as "Name (2)".

Uploaded files are stored in the instance's storage, set up by an
administrator in **Administration → Storage** (any S3-compatible bucket). If
storage isn't set up, or uploads are turned off there, **Upload** is disabled
and the page says **Uploads are off on this instance. Files already here stay
readable.**

## A file's detail

Selecting a file opens its detail:

- **Open** and **Download** for an uploaded file (images, PDF and text files
  can be opened in the browser; the rest download), **Open in Google Drive**
  for a Google file;
- **Summary**, **Written by Claude from the file's content**;
- **Details** — type, size, source, who added it, when it changed;
- **Opens** — how many in the last 90 days and in total. Repeated opens by the
  same person within 30 minutes count once. With `drive.history`, **Who opened
  it** lists the people.

The **⋯** menu has **Copy link** and **Cite in Chat**, which puts the file's
code into the message box of a channel you choose.

**Delete** removes an uploaded file and its opens from the project, and can't
be undone.

## Search

**Search files** (⌘F, at least two characters) looks at names, codes **and the
content** of files — uploaded ones and Google ones — and sorts by relevance.
Each result says why it matched (**Matched the name**, text from a scan, …).
Text in scanned documents is read too (the first 30 pages of a long scan).
Hidden files aren't searched.

If your Google account is connected, a section **In your Google Drive** also
shows files from your own Google Drive that aren't in any project yet — **Only
you can see these results** — with **Add to project**.

⌘K has a **Files** group, and **#** in Chat, task text and Claude conversations
cites a file by name or code.

## Google Drive

Google files come into a project as **references**: Stubwise doesn't copy the
file itself, and **Open in Google Drive** opens it on Google, with Google's own
sharing. It does read the file's **text**, with the Google account of the
person who added it, to write the summary and to make it searchable.

:::caution[Adding a Google file shares its content with the project]
Everyone in the project can then read the summary, find the file by its
content and ask Claude about it — even people who can't open it on Google.
The dialogs say so before you confirm.
:::

### Connecting your account

Use the profile menu → **Google account**, or **Connect Google account** where
a dialog asks for it. It is the same Google account as
[Mail and Calendar](/docs/app/mail-calendar/): one consent covers all three,
and Drive access is read-only — Stubwise never changes your Google files. An
account connected before Drive existed is asked to **Reconnect** to give the
new permission. Your instance needs a Google app first (see
[Google Workspace](/docs/integrations/google-workspace/)).

### Adding files

**Add from Google Drive** (in a project's Drive, needs `drive.upload`) lists
the Google files your account can see, searchable by name. Pick one or more
and **Add**. A file already in that project shows **Already in AUD**; the same
file can be added to another project, where it gets its own code.

### Linking a folder

**Link a Google folder** (in the Drive's **⋯** menu, needs `drive.manage`)
brings a folder into the project: the files directly inside it, not those in
its subfolders. Before you confirm, Stubwise says how many people will be able
to read its files and that it reads them with your account.

- Stubwise checks the folder **once a day**; **Sync now** updates it right away.
- New files come in, changed files are read again, files removed on Google
  show as **Deleted on Google**.
- A sync takes up to 500 files per folder.
- **Unlink folder…** (by `drive.manage`, or whoever linked it) takes its files
  out of the project with their opens; nothing changes on Google. If you link
  it again, the files start over with new codes.

The folder sync uses the account of the person who linked it. If that person
disconnects Google, loses the Drive permission or loses `drive.manage`, the
link **expires**: its files show as **Not available · Stubwise lost access**,
and managers see a banner — **Reconnect** for the person who linked it, **Ask …
to reconnect** for the others. Only the person who linked it can bring it back
with their account; anyone else with `drive.manage` can only unlink it and
link it again.

### A milestone's Google folder

A milestone can have **one Google folder**. There are two ways to give it one,
both for people with **Manage the Drive** in the project:

- **Create Google folder**, on the milestone. Stubwise's own service account
  creates the folder inside the project's **parent folder** in a shared drive,
  named after the milestone, with the project's subfolders (for example
  *Analysis*, *Documents*, *Offers*). It doesn't use anyone's Google account,
  and the folder belongs to the organization, not to the person who asked.
  The same action is available from the API and as the automation step
  **Create Google folder**, whose later steps can use the folder's link
  (`cartella.url`) and name (`cartella.nome`).
- **Link a folder of the project**: pick a Google folder already linked to the
  project. You can later move it to another milestone or unlink it; unlinking
  keeps it linked to the project.

The parent folder and the subfolders are set in **Project settings → Drive**
by people who manage the project: paste the link of a folder in a shared
drive. Stubwise checks that its service account can create folders there. The
subfolders are one level, at most 20 names.

Folders created by the service account are read with the service account:
their files show up in Drive, including the files inside the subfolders
(shown as *Analysis / file name*), but not deeper than that. If the instance
loses its service account, those files show as **access lost** until it's set
again. Stubwise never deletes anything on Google.

### Remove or hide

- **Remove from project** — for a file added one by one, or a folder file that
  is no longer available. The file stays on Google; here it loses its code and
  its opens.
- **Hide from project** — for a file of a linked folder that is still there.
  It disappears from the list, search and detail for everyone without
  `drive.manage`, and the next sync doesn't bring it back. **Hidden** (filter)
  → **Show again** undoes it.

An unavailable file keeps its opens, and can be found by name only.

## From Chat and Mail

- **Save to Drive** on a Chat attachment saves a **copy** in a project's Drive
  (up to 100 MB, with `drive.upload`). The copy and the message are
  independent: deleting one doesn't touch the other. See [Chat](/docs/app/chat/).
- **Attach → From the project's Drive** in the Chat composer attaches a
  **copy** of an uploaded file: in a project channel only that project's
  files, in a direct message only files everyone in it can see, never in
  company channels. Deleting or hiding the file afterwards doesn't remove the
  copy. See [Chat](/docs/app/chat/#attachments).
- **Attach → From the Drive** in the mail composer sends an uploaded file as a
  copy, and a Google file as a link. See
  [Mail and Calendar](/docs/app/mail-calendar/#writing).
- **Save to Drive** on an email attachment saves it in the conversation's
  project (when it is about a single one), for the mailbox owner with `drive.upload` there. See
  [Mail and Calendar](/docs/app/mail-calendar/#attachments).
