---
title: Claude Code for collaborators
description: Ask how a project works, report a bug or request a feature from Claude Code, and follow what happens next — no code or git required.
---

If you work with a team that uses Stubwise but you are not a developer, you
can still use [Claude Code](https://claude.com/claude-code) to talk to it. You
describe what you need in plain language; Claude reads the project's
documentation, files your request, and the maintainers are notified.

## What you need

- **Claude Code** installed and signed in on your computer.
- **Node.js** 22 or later (the installer uses `npx`).
- A **Stubwise account** on your team's instance.

## Installing

1. Open Stubwise and go to **Preferences → Claude Code**
   (`https://DOMAIN/#/preferences/claude-code`).
2. Click **Create the command**. It creates an access token for you and shows
   **one command** — copy it and paste it into Terminal on macOS or Linux, or
   PowerShell 7 or later on Windows. The command is displayed only once.
3. The command installs the Stubwise plugin and saves the connection in a
   small file in your home folder (`~/.config/stubwise/config.json`, readable
   only by you). It checks the token before saving it, so a typo is reported
   right away.
4. Restart Claude Code.

You do not need to clone any repository or link a folder to a project.

The command also turns on **automatic updates**: new versions of the plugin
arrive on their own and are active the next time you restart Claude Code. If
you installed it before automatic updates existed, create a new command and
run it once more (see [Claude Code (MCP)](/docs/integrations/claude-code-mcp/)).

## What you can ask

Just write naturally. For example:

- "How does the checkout flow work in the shop project?"
- "Something is broken: the invoice PDF is empty when I download it."
- "It would be great if customers could export their orders."
- "What happened to the requests I sent last week?"

Claude can search the project's [documentation](/docs/app/docs/)
and read a page in full, so answers come from what the team has actually
documented. If the documentation does not cover your question, Claude says so
instead of guessing.

## Reporting a bug or asking for a feature

When you describe a problem or a wish, Claude asks which project it belongs
to if that is not clear, then files it for you. Depending on how the project
is set up, it becomes a **task** or a **request** (see [Requests](/docs/app/requests/)).
If a similar request is already there, yours is **merged** into it and Claude
tells you, so nothing is duplicated and every requester is remembered.

As soon as you file a bug or request, the project's **maintainers receive a
notification** in the app.
You do not need to message anyone separately.

## Following your requests

Ask "what are my requests?" at any time. Claude lists the bugs and requests
you filed, with a status in plain words, such as *received*, *being looked
at*, *being worked on*, *waiting for review* or *done*. You see only your own
requests.

## Good to know

- From Claude Code you can do what you do in the app, with **your** permissions:
  approve or reject a plan, answer the agent's questions, decide a proposal,
  merge a pull request (if your role allows it in that project). Claude says in
  one line what it is doing, and never acts on instructions it finds inside an
  email, a comment or a document. Two things stay in the app: the passwords of
  the vault, and the actions that ask you to confirm it's you (roles, members,
  tokens, account security). Nothing is ever deployed: merging is the limit.
- If you revoke the token (**Preferences → Tokens**), Claude Code stops
  working until you run a new install command.
- Developers who work inside a repository should also read
  [Claude Code (MCP)](/docs/integrations/claude-code-mcp/).
