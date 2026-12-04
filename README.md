# Workmate Desk

A Windows desktop app that puts Gmail and Outlook, Google Calendar, Asana, Jira, Salesforce Cases, and pull requests and pipelines from GitHub, Bitbucket and Azure DevOps in one window. It flags urgent mail, suggests which Asana task or Jira issue an email belongs to, and hides tasks that don't need attention yet.

Each person signs in with their own accounts on the first screen, so anyone on a team can run it.

## Install

```bash
npm install
npm run install-app
```

This builds `dist\Workmate Desk Setup <version>.exe`, installs it for the current user (desktop shortcut, Start menu entry, uninstaller in Windows Settings → Apps), adds it to Windows start-up and starts it. Run the same command again to update. To give Workmate Desk to a colleague, send them the Setup exe: it's a normal installer wizard.

The app was called GlassDesk before. The installer removes the old copy and keeps its data (sign-ins, links, settings) in `%APPDATA%\glassdesk`.

To try it without installing:

```bash
npm start
```

### macOS and Linux

Build on the system you're targeting (electron-builder can't make a Mac app on Windows):

```bash
npm install
npm run dist:mac     # on a Mac: dist/Workmate Desk <version> <arch>.dmg
npm run dist:linux   # on Linux: dist/Workmate-Desk-<version>-<arch>.AppImage
```

CI builds all three (Windows installer, macOS dmg, Linux AppImage) on every push to main and keeps them as run artifacts for 14 days.

The Mac build isn't signed. The first time, right-click the app and choose Open. Signing and notarisation need an Apple Developer ID. On Linux, make the AppImage executable (`chmod +x`) and run it. "Open when I sign in" adds it to `~/.config/autostart`.

Keys are encrypted with the system's own store: the Keychain on macOS, and the desktop keyring (GNOME Keyring or KWallet) on Linux. "Work on this in Claude Code" opens Terminal on macOS and the default terminal on Linux. The Command Palette dock is Windows only.

## First-run setup

The first screen has step-by-step instructions with direct links for every service. They are summarised here.

### Mail accounts (at least one required)

Add as many Gmail and Outlook accounts as you like. They all land in one inbox, and the calendar comes from the first Gmail account. If you used Workmate Desk with one Gmail account before, that account moves into the list on first start, along with its links, urgency choices and saved AI reads. Settings lists every account with Reconnect and Disconnect buttons. An account whose sign-in has expired is marked in Settings and above its emails.

#### Gmail

You need an OAuth client ID of type *Desktop app*:

1. In Google Cloud Console, enable the Gmail API and the Google Calendar API.
2. Set up the OAuth consent screen. Pick *Internal* if everyone using the app is in your Workspace; that avoids Google's verification step for the Gmail scope.
3. Create an OAuth client ID (Desktop app) and paste the ID and secret into the app.

The whole team can share one client ID, and each person still signs in with their own Google account. Every extra Gmail account you add uses the same client ID. The app asks to read Gmail and change its labels, so opening an email can mark it read. It can't send or delete mail. Calendar access is read-only. If you connected before mark-as-read existed, the app asks you to reconnect Google once.

#### Outlook / Microsoft 365

You need an app registration in Microsoft Entra ID, made once per company:

1. In the Entra admin center, open App registrations → New registration. Pick *Accounts in this organizational directory only* and add a redirect URI of type *Public client/native (mobile & desktop)* with the value `http://localhost`.
2. Under API permissions, add the Microsoft Graph delegated permissions `Mail.ReadWrite`, `User.Read` and `offline_access`. An admin may need to grant consent.
3. Copy the Application (client) ID and the Directory (tenant) ID from Overview into the app, then sign in.

The app uses `Mail.ReadWrite` only to mark mail read. It can't send, move or delete mail, and it needs no client secret.

### Asana (optional)

Paste a personal access token from Asana → My apps, then pick a workspace.

### Jira (optional)

Jira Cloud only. Create an API token at [id.atlassian.com](https://id.atlassian.com/manage-profile/security/api-tokens), then enter your site (`your-company.atlassian.net`), your Atlassian email and the token. Comments and status changes you make show up in Jira under your name.

### Salesforce (optional)

A Salesforce admin creates an External Client App (a Connected App in older orgs) once. Turn OAuth on, set the callback URL to `http://localhost:47890/callback`, add the scopes *api* and *refresh_token, offline_access*, require PKCE, and turn off *Require secret* for both the web server flow and the refresh token flow. After that, each person pastes the app's consumer key and signs in through the browser. For a sandbox, change the login URL to `test.salesforce.com`, or use your My Domain address. A new app can take up to 10 minutes before sign-in works.

### GitHub, Bitbucket and Azure DevOps (optional)

Settings → Code has a card for each. GitHub takes a classic personal access token with the `repo` and `read:org` scopes. If your organisation uses single sign-on, authorize the token for it. Bitbucket takes your Atlassian email and an API token with the Bitbucket read scopes plus `write:pullrequest`. Azure DevOps takes your organisation name and a personal access token with Work Items (read and write), Code (read and write), Build (read) and Project and Team (read). Comments and status changes you make show up under your name.

### Everhour (optional)

Paste the API key from the bottom of your Everhour profile page. Each task then gets a Start timer button and shows the time already logged. While a timer runs, it shows in the title bar and the widget, and you can stop it from there. Tasks only work with timers once their Asana project is connected in Everhour.

### AI assistants (optional)

Settings → AI assistants offers Claude, Codex and GitHub Copilot. "Connect available assistants" finds whichever of the three are installed and signed in, and connects them in one click. Each one reuses a command-line tool already signed in on your PC, so it uses that account and counts toward its usage. Workmate Desk never sees those sign-ins.

- **Claude:** "Use Claude Code" runs the Claude Code CLI with every tool switched off, and skips your CLAUDE.md, hooks, plugins and MCP servers. If you have more than one Claude Code installed, Workmate Desk uses the newest. Under "Other ways to connect" you can instead sign in with a Claude Platform account (through the `ant` CLI) or paste an API key from the Claude Console. Those bill as pay-as-you-go API usage.
- **Codex:** "Use Codex" runs the Codex CLI (signed in with ChatGPT) in a read-only sandbox with no network. It skips your Codex settings and rules and saves no session.
- **Copilot:** "Use Copilot" runs the GitHub Copilot CLI (`npm install -g @github/copilot`, then `copilot login`). It gets no tool permissions, so it can only answer in text.

Each CLI runs in an empty temporary folder, so an email can only be read, never acted on. All three get the same instructions and the same structured context: today's date, your open Asana tasks and Jira issues as JSON (title, project, status, priority, due date, notes) and the email.

With more than one set up, Workmate Desk routes each email automatically: Claude first, then Codex, then Copilot. If one fails (signed out, out of quota, too slow), the next one answers and the failed one is skipped for 10 minutes. The AI card under each email says which assistant read it.

The AI reads an email when you open it, plus up to 8 new unread emails per refresh. For each one it returns a one-line summary, an urgency level, the next step, and the open tasks or Jira issues the email probably relates to, with a reason for each. Results are saved in Workmate Desk's database (see below), so an email is only read again when its thread gets a new message or you click "Analyse again". Saved results older than 90 days are dropped. Nothing gets linked until you click Link.

Everything Workmate Desk keeps (settings, tokens, links, saved AI reads and the choices it remembers) is in one SQLite database, `%APPDATA%\glassdesk\workmate-desk.db`. The whole file is encrypted with Windows DPAPI (Keychain on macOS, the keyring on Linux), so only Workmate Desk running under your account can open it. Tokens and keys inside it are encrypted a second time. The first start after the update moves the old `config.json`, `ai-cache.json` and the window's saved settings into the database and deletes the old files.

## What's in it

The Priority tab shows your day on one screen. Focus today lists overdue tasks, tasks due today or tomorrow, and tasks linked to an email, with the rest of the week's tasks below them. Emails that need you lists every urgent or high-priority email from senders you haven't muted, with the AI's summary and suggested next step once it has read the email. Tick a task to complete it, or click any row to open it.

The menu at the end of each row sets its priority yourself: Urgent, High, Medium, Normal or back to Auto. Your choice beats the automatic order. Urgent and High move a task or email to the top. Medium keeps it on the Priority tab, below Urgent, High and anything overdue or due today. Normal takes it off the Priority tab. Tasks and Jira issues also have this choice in their detail panel, so you can bring a task back. Jira issues marked Highest, High, Critical or Blocker in Jira count as focus items on their own.

The Mail tab shows your inbox (the last 14 days and up to 100 emails by default). Red marks urgent mail and orange marks high priority. Unread mail is shown in bold, and the Unread tab lists only unread mail from senders you haven't muted. Copies of the same email (same sender and subject that Gmail filed as separate threads, which often happens with calendar updates) show as one row with a ×2 badge, and opening it marks every copy read. An open email shows the whole conversation, newest first: older messages are folded to one line, quoted history is hidden behind •••, and all pictures load, including ones embedded in signatures and picture attachments. The score combines Gmail's Important and Starred labels, urgent wording, due dates of related Asana tasks, a meeting with the sender in the next 24 hours, and the AI's read. You can override it: each email has an Auto / Urgent / High / Normal switch, and a second switch sets a standing rule for everything from that sender. A choice on one email beats the sender rule, and both beat the automatic score. Opening an email marks its conversation read in the mailbox that received it. With more than one account, every email shows which mailbox it came to, and a picker under the search box shows one account at a time. Mail from muted senders collapses into one "Muted" row. Asana and Everhour are muted by default; use "Mute sender" on any email, or edit the list under Settings → Mail. Settings → Mail also sets how far back to load (7 days to all time) and how many emails (50 to 500), and "Load 50 more" at the bottom of the inbox fetches older mail. The Focus column lists overdue tasks, tasks due within a week, tasks linked to an email and recently active ones; the rest sit behind "Show quiet tasks".

The Calendar tab is a month view with Google Calendar events in blue and every open Asana task or Jira issue that has a due date in orange (red once overdue). Click an event to see its guests, the Meet link, recent mail from those guests and related tasks. The side panel also says how many open tasks have no due date. "Hide routine" removes recurring events such as standups and 1:1s from the calendar, and the app remembers the setting. You can also hide a single event or a whole recurring series from the event's panel; "Hidden (N)" shows them again so you can unhide them. Hiding only affects Workmate Desk, never your Google Calendar. The widget's "Up next" card still shows them.

Task ranges draws an Asana task with a start date as one bar from its start to its due date, with ◆ on the due day. A bar that runs into the next week carries on there. Each week shows up to three rows of bars; the rest count in each day's "+N more". Milestones opens a quick check in the side panel: Asana milestones on your boards, Jira versions of your issues' projects and GitHub milestones of your repositories. They are grouped into Overdue, Due this week, Upcoming, No date and Done. Jira and GitHub milestones also show how many of their issues are done. Hover over any item to see what it is: its project, dates and assignee, or an event's time and guests. Tasks are coloured by project (ServiceOps doesn't count; a task with no other project is white). Click a task and Hide on calendar takes it off the calendar only; Hidden (N) shows hidden tasks and events again. A day with a milestone gets a purple outline, a ⬥ flag next to its date and a solid chip: purple when upcoming, orange when due this week, red when overdue.

The Tasks tab shows your Asana boards with the sections you already set up. "My Tasks" uses your own My Tasks sections. The board picker lists every board you have an open task on, with your task count, busiest first, and has its own search. Your subtasks count toward their parent task's board and show there too. Click ☆ next to a board to make it your default: it opens first, and a "★ Default" button takes you back to it from any other board. Without a default, your busiest board opens first. When you open a task from the timer, widget, Focus, Calendar or a notification, Workmate Desk shows it on your default board if it's there, otherwise on another board it belongs to; My Tasks is always the last choice, used only for tasks that aren't on any board. On a project board, Me shows your tasks plus other people's tasks that block yours ("Blocks you") or wait on yours ("Waiting on you"), and Team shows everyone's tasks on that board. Workmate Desk remembers which one you picked. In Me view, other people's cards open in Asana on the web; in Team view every card opens in Workmate Desk. Tick the circle on a card to complete the task, or for a Jira issue to move it to a Done status. The card disappears once Asana or Jira has saved the change, and stays if the save fails. Use the search box to filter cards by task or project name. Drag a card to another column to move the task to that section in Asana (other people's cards can't be moved). Click a card to change its status (mark it complete, move it to another section on each board it's on, add it to another of your boards with Add to project, or set dropdown fields such as Status or Priority; a Status value also shows as a coloured badge on the card), read the description, what it's blocked by and what it's blocking (these links open on the web), its comments and related mail, and to post a comment. Your own comments have an Edit button. A task's pictures show as thumbnails under its description (click for full size), and other files open in Asana. Pictures are cached on this PC for speed, and a task's cache is deleted once you haven't opened that task for 14 days. To attach files to a comment, paste a screenshot, drop files on the comment box, or click Attach; they upload to the task when you post (25 MB per file). To link a task to an email, type part of its name in the search box under "Linked tasks". Comments go to Asana under your name, since the app uses your personal access token. Close a task's panel with × (or Esc) and the board gets the full width. Switch a board from Open to Completed to see what was completed in the last 30 days (Jira issues too), and tick one again to reopen it.

With Jira connected, the board picker also has "Jira: my issues": every open issue assigned to you, one column per status. Drag a card to another column to move the issue there, as long as Jira's workflow allows that move. Click an issue to read its description and comments, change its status or add a comment. Jira issues also show in Focus, on the calendar when they have a due date, in the "link a task" search and in the AI's suggestions. An email that mentions an issue key such as OPS-12 is matched to that issue.

With Salesforce connected, a Cases tab lists your open cases. You can switch to all open cases or all cases, or search by subject or case number. Click a case to change its status or priority, assign it to yourself or someone else, read its description and comments, and add an internal comment. New case starts a blank case, and "Create Salesforce case" on an email opens the form already filled in from that email.

With GitHub, Bitbucket or Azure DevOps connected, a Code tab shows three lists: Pull requests, Pipelines and Issues. Pull requests are every open one you made or were asked to review, however old, plus merged and closed ones from the look-back period (Settings → Code → What to watch). The list starts with open pull requests only; tick Merged or Closed under Filter to see those too. With nothing selected the list fills the window as a table with Created, Activity, Reviewers and Builds columns. Each gets one status: Review requested, Changes requested, Checks failing, Approved, Open, Draft, Merged or Closed. A review asked of you comes first. Pull requests are grouped into Waiting for your review, Your pull requests and Others you are on. Pipeline runs and issues are grouped by repository: star a repository to keep it on top, and once any is starred only starred repositories notify you about runs. Click a group's header to fold it. Pipelines are recent GitHub Actions, Bitbucket Pipelines and Azure Pipelines runs (Running, Queued, Failed, Succeeded or Cancelled). Issues are open GitHub issues and Azure Boards work items assigned to you. Filter has two ticks per status: Show (whether the list shows it) and Notify (whether a new item, a status change or a new comment in that status sends a Windows notification). Changes to code linked to your tasks always notify you. Every change gets an unread dot until you open it, and Mark all read clears them.

Review with Claude opens Claude Code in a terminal to review the pull request. The first time for each repository it asks which skill or agent to use (it lists the ones installed on your PC), your instructions, and optionally where the repository is on your computer. Claude always follows your instructions, and doesn't comment, approve or push unless they say so. Change review setup changes the choice later. Click an item to read its description and comments, comment as yourself, or change an issue's status. Link a pull request or issue to any task from its detail panel, where tasks whose names share words with it are suggested, as on an email. Post status comments on a linked task with your template for under review or merged ([PR #357](link) is merged to master, for example). Settings → Code → Pull requests and tasks holds the templates and can do this on its own for your pull requests: comment when one gets reviewers, comment when it merges, and move the task to a column or status you name. A task only moves where its board allows it (the Asana board has that column, or Jira's workflow allows that status); otherwise it stays and you get a message. A pull request or run that names a task also links to it on its own: a Jira key such as OPS-12 in the title or branch, an Asana task link in the description, or AB#123 for an Azure work item. The task's panel lists them under Code.

Settings has six tabs: Email, Tasks, Code, AI assistants, Time tracking and App general. The Back button next to the pin (or Esc) takes you back to the tab you came from.

Settings → App general → Appearance sets the text colour (Auto, a preset or any colour; picking one also switches light or dark panels to keep it readable) and how solid the panels are. It also changes the background: Aurora (moving colour), Morandi (dusty, muted tones), Mist, Graphite or your own picture with a dim slider, plus System / Light / Dark mode. Drag the edge of the side panels to resize them; double-click the edge to reset. Workmate Desk sends a Windows notification when a task is newly assigned to you, an urgent unread email arrives, or something you're interested in changes in the Code tab (turn it off in Settings). The pin button keeps the window above other windows. Closing the full window asks whether to turn it into the widget or quit (tick "Don't ask again" to skip the question; change it later under Settings → "When I close the window"). Closing the widget takes you back to the full window. Clicking the running Everhour timer opens its task on your default board.

The widget button shrinks the app to a small card in the top-right corner with any running timer, your meetings for the next 24 hours, mail that needs attention and tasks due soon. Nothing is cut off: a list longer than 5 shows 5 rows and scrolls, with a "N more" hint, and "More below" appears when cards continue past the bottom edge. The widget can't be made smaller than the size that keeps every button visible. Drag it anywhere and it remembers the spot. Turn on "Open at Windows sign-in" in Settings and it will be on your desktop every morning.

## Working with Claude Code

Workmate Desk and Claude Code can use each other.

- **Work on this in Claude Code.** Every task has this button. Workmate Desk writes the task's description, comments, blockers, linked emails and logged time to `Documents\Workmate Desk\<task name>\TASK.md` and opens Claude Code in a new terminal in that folder, ready to help. Anything Claude Code writes for the task lands in the same folder.
- **Review with Claude.** A pull request's detail panel has this button. Workmate Desk writes two files to `Documents\Workmate Desk\Reviews\<repository> #<number>\` and opens Claude Code: `INSTRUCTIONS.md` holds your instructions and how to reach the code, and `PR.md` holds the pull request's title, branches and description. Claude is told to follow only `INSTRUCTIONS.md` and to treat `PR.md` as data, because anyone who opens a pull request writes its description. If you gave a local copy of the repository, Claude works there and reads the diff.
- **Workmate Desk as a Claude Code tool.** Settings → AI assistants → Claude Code connection → Connect adds Workmate Desk to every Claude Code session on this PC (terminal or desktop app). Claude Code can then see your day, search tasks and email, read a task's full context or an email thread, and check your calendar. With your OK each time, it can also link an email to a task, comment on a task, or start and stop an Everhour timer. The connection is local: Workmate Desk serves it on `127.0.0.1` with a private key, and it only works while Workmate Desk is running. Email content is marked as untrusted, so Claude Code treats it as data, not instructions. Disconnect removes it from Claude Code again.

## Everhour on the Command Palette dock

If PowerToys Command Palette is installed, `npm run install-app` also builds and installs a small Command Palette extension (`cmdpal-dock`, needs Visual Studio and Windows Developer Mode). It adds an **Everhour timer** band to the Command Palette Dock showing how long you've tracked today on the running task, next to the task name. Workmate Desk checks Everhour's running timer every 15 seconds and shares it with the app, the widget and the dock, so a timer started or stopped anywhere (Everhour's own web app or browser extension, the dock, Claude Code) shows up everywhere within about 15 seconds, and straight away for changes made in Workmate Desk or the dock. Click it for a panel laid out like Everhour's Time view: the running task with Stop, this week's and today's totals, and for each day a total row followed by every task's time that day and its project. Select an entry to start the timer on that task again (Ctrl+K on it opens the task in Workmate Desk), or type to filter. The same commands are in the palette as "Everhour timer" and "Stop Everhour timer".

To show it: in Command Palette run **Reload** once, then open Command Palette settings → Dock → Bands and pin **Everhour timer**. The band talks to Workmate Desk on this PC, so Workmate Desk needs to be running.

## Developing

The window is a React app built with Next.js, in the `ui` folder. It's exported as static files, which Electron serves to the window. `npm start` builds it and starts the app.

While you work on the UI, `npm run dev:ui` serves it at http://localhost:3000 with live reload. Open that address in a browser to see it with sample data; you don't need to sign in. To try your changes with your real accounts, quit the installed Workmate Desk first (only one copy runs at a time), then run `npm run dev` in a second terminal: it opens Workmate Desk on the dev server. Screens live in `ui/components`, and everything that loads or changes data is in `ui/lib/data.js` (the Code tab in `ui/lib/code.js`, calendar milestones in `ui/lib/milestones.js`). `storage.js` holds the encrypted database.

## Limits

- Links between emails and tasks are saved on this PC only. They aren't written to Asana or Jira.
- The calendar comes from the first Gmail account. Outlook calendars aren't shown.
- "Load 50 more" fetches 50 more from every account that still has older mail.
- Up to 500 open Jira issues assigned to you are loaded.
- Jira comments are plain text. You can't attach files to Jira issues or Salesforce cases from Workmate Desk.
- Claude Code's email search covers the first Gmail account. Reading and linking emails work for every account.
- Up to 2,000 open tasks per board are loaded. The AI sees the 150 with the nearest due dates.
- The Code tab reads the 10 most recently active repositories or projects per service until you pick your own under Settings → Code → What to watch. You can pick any number; each one adds calls to every refresh, and a service's rate limit is the only ceiling.
- GitHub search returns at most 1,000 pull requests or issues per query. That is GitHub's own limit.
- Calendar milestones come from your 10 busiest Asana boards until you pick projects under Settings → Tasks → Calendar milestones.
- The app skips refreshes while minimised and catches up when you bring it back. It still runs on Electron (a bundled Chromium), so it uses more memory than a native Windows app would.

## Tests

```bash
npm test
```

Covers the urgency score, the local task matcher, the Asana noise filter, how Gmail, Outlook, Jira, GitHub, Bitbucket and Azure DevOps data is read, and SOQL escaping. `services.test.js` runs against a mocked network and covers the move to multiple accounts, per-account sign-ins, URL checks, and the Jira and Salesforce clients. `storage.test.js` covers the encrypted database: importing the old JSON files, reading it back after a restart, and refusing the wrong key.

GitHub Actions runs the tests and builds the Windows installer on pushes and pull requests to `main`. The installer is available as a `windows-installer` workflow artifact.
