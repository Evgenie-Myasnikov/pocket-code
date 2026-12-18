# Pocket Code user guide

[Documentation](README.md) · [Русский](USER_GUIDE.ru.md)

Pocket Code is a Windows host and Android companion for local AI coding tools. Windows and Android can both send chat messages. The host must be running for fresh history, AI requests, files, repository edits and update downloads.

## Chat composer and message actions (unreleased)

The shared assistant-ui composer has a **+** menu for files and, in a new chat,
the project folder. Adding a folder explicitly makes it appear under Projects;
importing provider history does not fill the sidebar with every working directory.
Provider selection stays in the chat list. Existing conversations keep their folder.
Right-click a chat to rename it or review its removal. **Erase permanently** deletes its original local provider history and clears the Pocket Code cache. Paired devices clear cached copies when they reconnect. **Only remove from list** keeps the provider original.

On Windows, click the first chat and Shift-click the last to select a range. Ctrl-click adds or removes individual chats. Press Delete to review the selection. To clear a folder for the current provider and account, open the folder menu and choose **Delete all chats in this folder**. The confirmation counts eligible chats across the folder, including hidden rows. Running chats are kept.

Hover over a chat or focus its row and use the bell to mute or restore alerts for that conversation on this device. On touch screens, use the chat actions menu (…). Muting keeps the messages, progress and approval cards visible.

**Microphone** inserts recognized text into the draft; review it and press Send.
Android uses the installed speech-recognition activity, Windows opens system
dictation (Win+H), and supported browsers use their speech-recognition service.
Availability, language downloads, microphone consent and network requirements
depend on that service. Pocket Code does not send microphone audio to a coding
provider. This is dictation, not a live voice conversation.

**Edit message** and **Regenerate response** create a separate conversation at the
selected user request. Confirm the edited text or repeat the original request;
the source chat remains intact. Repository files are not rolled back. Inline
attachments and permitted local files are restored before sending; an unavailable
attachment blocks the action rather than silently disappearing. A file restored
from a local path uses its current contents. Older messages may need loading first.
Wait for the current run to finish before branching. An installed provider must
support the exact history boundary; unsupported versions show an error. These
actions reuse the current model and permission settings.

## Mobile navigation

The phone starts on **Chats**. A bottom bar holds Chats, Board and More
(Rules, Changelog, Settings and the PC connection); it is hidden inside an open
conversation, where the Back arrow returns to the list and its dot shows the state
of your other chats. Back on the Chats list leaves the app; Back from another
section returns to Chats. Returning to Chats preserves the selected conversation
and draft. Chats that need you, from every provider, are listed first under
**Needs you**; the rest are grouped by Today, Yesterday and Earlier with relative
times. Provider chips above the list switch between Claude, Codex and Copilot.
On Windows, Ctrl+N starts a chat, Ctrl+Tab/Ctrl+Shift+Tab switch chats and Ctrl+/ lists the shortcuts.

Chats use one searchable list on Windows and Android; the tile view and view switch are removed. Saved tile preferences do not change the current list.

A running answer follows its rendered height until you scroll upward.
Already received text appears immediately on entry; new letters fade in with a
short pause between words. Appearance controls the reveal speed; Instant and
reduced motion bypass the effect.

<a id="qr"></a>
The Windows sidebar groups chats by their project folder. Click a folder to show or hide its chats. The New chat icon (Ctrl+N) stays in the left rail when the sidebar collapses, alongside shortcuts to recent chats. Rules, Changelog and Settings sit at the bottom of the rail. Use the project folder picker to browse folders or search by name or full path. Only projects available to the connected host can be selected.

## Install and connect

1. Run **Setup Pocket Code.cmd** on Windows. Setup reuses a supported Node.js installation or downloads a private LTS runtime and verifies its checksum. It installs development dependencies, builds the shared UI and desktop shell, and creates shortcuts. You do not need the Android SDK to install a released APK.
2. Open desktop **Settings → AI providers**. Choose Claude, Codex or Copilot and inspect installation, server and sign-in states. If automatic detection fails, choose a supported manual sign-in method. Complete login in the provider's PC window or browser, then refresh. See [sign-in methods](PROVIDER-SIGN-IN.md).
3. Open **Chats**, choose a provider, then **New**. Choose the project for the new conversation. Existing chats keep their original folder.

### Optional Android setup

1. Open **Settings → Connection** and enable phone access. Choose LAN or internet. On the next host launch, select the pairing address.
2. Install the released APK on Android. Open **Settings → PC connection → Scan QR code**, point the camera at the selected PC QR and allow pairing. No manual address/key entry is required for the normal flow.

Treat the QR as a password. The host gives each paired device its own credential. Windows Connection lists devices, status and disconnect controls. Revoking a phone requires pairing again. A changed temporary tunnel address may also require a fresh scan.

Closing/minimizing Windows hides it in the tray. **Tray → Exit** ends the application and its owned host. Enable Windows startup or reconnect in **Settings → Windows application**. Explicit disconnect remains disconnected. Sleep, shutdown and network loss can interrupt remote access; cached content is not proof that the PC is online.

<a id="chats"></a>
## Chats and model selection

**New** is the first item in the conversation list. A real conversation is created when the first message is sent. On Windows, choose a provider in the side rail; on mobile choose it in the chat list or new-chat context. Project/provider selectors are not a way to move an existing history to another repository.

Use search to find a conversation. Supported local Claude Code, Codex and Copilot histories appear from allowed PC folders. Cloud-only conversations and some provider-specific desktop artifacts are unavailable. A busy Codex Desktop writer can block sending; release the chat on the PC and retry explicitly. A rejected send keeps a recoverable draft rather than silently resubmitting it.

The model selector is below the message field. **Unreleased Claude improvement:** it reads the installed Claude catalog, includes exact versions when reported and offers **Other version…** for a full model ID. Aliases such as Sonnet can change their target after a provider update; a full ID pins it. The selected model persists. If the catalog cannot load, aliases and manual IDs remain available. The account/provider decides whether a selected ID is actually allowed.

Codex reasoning effort appears when advertised for the model and is saved per model. Model and effort changes apply to the next turn. Provider runtime version and model version are different: the installed runtime is shown in account settings. [Provider capabilities](PROVIDERS.md)

Send with the arrow or **Ctrl+Enter / Cmd+Enter**. A running chat accepts clarifications where supported; they may be queued rather than immediately interrupting a command. Stop affects that chat. Switching sections or minimizing the phone does not stop the PC job.

**Unreleased composer update:** the shared input grows with a multiline prompt up to a bounded height. Attachments, model/effort controls and compact send/stop buttons stay within the same surface. Fresh response characters softly fade into view; already loaded history and code blocks remain still. No artificial typing queue delays the response. The operating system's reduced-motion setting disables the effect.

Pocket Code sets no limit on how many different Codex chats can run at once. Each chat can have one active turn. Claude, Copilot and Gemini each allow up to three simultaneous jobs. Use separate Git worktrees when chats might edit the same files. Markdown task chains in a Git project create their own worktrees for successive steps and offer a cumulative diff for one manual merge.

When the provider streams a file write, the chat shows the file name, received byte and line counts, and the most recent lines. Open the file row to inspect the code or diff. A failed command stays visible in the transcript and expands to show the command and its output.

**Provider events** opens the chronological journal of a Pocket Code run. It shows timestamps, SDK or CLI event names, and available status details. Select **Earlier events** to read back in pages of 50 and **Latest events** to resume live updates. Capture begins on an updated host. Chats imported from another CLI have no journal for turns run outside Pocket Code. File changes still open from the turn result in the desktop side panel.

Below the conversation, token usage shows the generated output, measured speed, session total and share of the context window when the provider supplies the corresponding data. To hide the entire row on this device, turn off **Settings → Chat → Show token statistics**. The last recorded reply remains available when you reopen the chat. After a successful file change, open the result card to inspect the changed files, additions and deletions, or open the output folder or working folder. Each card covers one response.

## Attachments and history

**AI task drafting.** Use the sparkle button in the composer to **Improve with AI**. For an empty field, choose **Fill with AI** and describe the desired result. Choose an available Claude, Codex or GitHub Copilot account. To use an OpenAI-compatible API, add its URL and API key in the AI provider settings, then open **API connections** in the drafting dialog and choose the connection and model. The PC sends the field and its displayed context to that provider when you generate a suggestion. The dialog shows why a local provider is unavailable. After signing in or updating its CLI, refresh the list. Codex also shows its remaining input budget. You can edit, regenerate or apply the result before sending the message, saving the card or running the tasks.

In **Tasks**, select the project and choose **Create task**. Type a description or load a Markdown or TXT file, edit the text, and choose **Start task**. The title is optional. You can enter one or use AI to suggest a title from the description. The sparkle button beside the description lets you review and apply a revision.

**Plan a task chain.** In **Tasks**, choose the project folder. **Create chain → Plan with AI** accepts a plan and related text files from the project or your device. Pick a planning provider and generate a draft. Review the proposed order, source and executor for each step. You can edit fields, move, add or remove steps, or ask for a revision and choose whether to apply it. **Start chain** starts the reviewed plan.

**Parallel work inside a step.** With **Allow parallel subtasks** selected, the step asks its agent to use available native subagent tools for independent work, then reconcile the results before completion. The step displays child activity reported by the provider. Open its chat to inspect the available child context. Provider support varies.

**Inspect a step.** Open **Step context** and switch between the task, shared context, previous handoff, paths and full prompt. **Paths** shows the selected project, recorded working directory and selected source files. Device uploads have a private copy on the PC. A new Git-backed step can have a separate working directory for its branch.

**Markdown tasks.** Open **Tasks**, select the project and provider, then choose **Create chain → Import Markdown**. Choose the main context file and the Markdown files that describe the tasks. If the main file lists task paths or links, the preview uses that order and identifies missing files. For a single-file plan, put the shared context first and start each task with a `## Task title` heading.

Choose **Start linked chats** to run each step in its own chat. The PC starts one step at a time in the selected project. Each chat receives the common context, the current task and the previous step's result. The host advances after the agent explicitly confirms completion. Open a waiting step's chat to handle approvals. When a turn ends without confirming completion, the host retries that step with its previous report. In a looped chain, a stopped or failed step is recorded with its error and last output, then handed to the next step; later steps and laps continue. Without a loop, a stopped or failed step ends the run. **Stop chain** always stops the whole chain.

In **Tasks**, open a chain to see its current stage, assistant output and results. Each step includes its context, full prompt and **Open chat**. The conversation opens beside the task or takes the full width on narrow screens. Close the panel to return to the same place. Linked chats are accessed through their task. Stop an active chain before deleting it. Choose to remove just the chain or also erase its linked chats. The latter previews known step and retry chats, deletes their local provider originals, clears cached copies and reports any failures for retry. The chain button in a linked chat returns to its steps. Closing the panel leaves the host running the queue. After a host restart, a looped chain records the interrupted step and continues with the next one; inspect its linked chat if needed. A chain without a loop stops for review. To run the entire batch in one chat, use **Prepare draft → Send**.

Use the paperclip, or paste an image/file on Windows. Image attachments show thumbnails; other files show tiles. Remove an attachment with its cross before sending. A message accepts up to ten attachments, each at most 10 MB. Uploads are stored on the host; a missing file may need to be attached again.

The app shows recent history first and loads older pages as you scroll. Loading and history-boundary messages distinguish waiting from the end. Use the jump controls to reach the beginning or newer messages. Position is saved per chat. If the agent was working when you left, returning follows the new messages; idle chats retain the reading position.

Reopening a recent chat shows its cached messages immediately while the PC checks for new or changed replies. Each connection, provider and API account has a separate transcript cache. Previously saved pages also work offline when local storage is available. The cache is limited and is not a complete offline archive or draft backup. A file preview shows the current file on the host, which may differ from the original result.

## Tool activity, subagents and results

Commands and edits appear as compact activity rows. Expand a row for details, output or errors. Available subagents open a child context; return to the parent with Back. Providers differ in whether they expose a full transcript, task/result summary or no child context. Unknown status is not proof of completion.

**Results** scans available history independently of the visible messages. Choose Images, Documents or Links, then assistant results or your sources. Code and Tools are not result categories; inspect those in messages or Review. Scanning can continue gradually, reports errors and offers retry. It is not an inventory of every file on disk.

Select an image to zoom, pan or fit it to the screen. External images require explicit loading. Markdown and supported documents render in the viewer; arbitrary office/interactive provider artifacts do not have full native renderers. The eye in the chat hides surrounding controls for reading; use the restore control or Back to leave reading mode.

<a id="diff"></a>
## Review changes

Open **Review** from a chat when repository changes are available. Its heading identifies the repository and branch. Review is scoped to the chat project, including edits made outside that AI turn. Inside a larger Git repository, the project path limits the comparison.

| Control | Meaning |
| --- | --- |
| All changes | Uncommitted changes, including eligible new files |
| Staged changes | Changes already in the Git index |
| Branch changes | Committed differences against the selected base |
| Auto | Split on a wide panel (about 900 px), Unified on a narrow one |
| Unified | Added/removed lines in one sequence |
| Split | Two equal halves with wrapped lines; unavailable when a side would be under about 40 columns |
| Inline highlights (automatic) | Emphasize changed spans within lines when available |
| File types | Hide selected extensions such as .png |
| Wrap lines / fit width / ignore whitespace | Wrap long lines (default on phones), shrink unwrapped code to at least 60%, or hide indentation-only changes |
| Code size | 10–24 px, independent of UI scale |

Each file shows a status (New, Deleted, Not in Git, Binary, Generated) and its line counts; generated files such as lock files start collapsed. Open the file list from the toolbar (on Windows it stays beside the diff), mark files **Viewed**, collapse or expand all, and use **Next** to go to the next unviewed file. A viewed file that the agent edits again is marked **Changed since viewed**. Tap a line number (Shift+click for a range, or long-press the code) and choose **Ask the agent** to add `path:Lnn` with the quoted lines to your message draft; you still send it yourself. **More context lines** and **Whole file** expand unchanged lines. The **Changed N files** chip under a turn opens Review on that turn's files first. On Windows: Ctrl+Shift+D opens Review, N/P move between files, V marks the current file viewed and Ctrl+B switches columns. Refresh re-reads Git; a network error can leave a retained, stale comparison. Review does not stage, commit, approve, merge or publish.

## Boards, rules and changelogs

**Board** lists repositories that already have a board or a connected Miro board. **Add project board** explicitly creates a board for a repository; projects without one stay out of the list. Create a note with **+ Note**, a column **+**, or a long-press on empty canvas (right-click on PC). Move notes between version columns by dragging, the note **Version** field or **Move to version…**. Long-press or right-click a note or board card for its action menu; **Delete…** is the last item and asks for confirmation. A card shows the stage of its latest AI task; tap it for the task result. [Full board guide](BOARDS.md)

**Rules** and **Changelog** are separate sections. Select a Git project and open its Markdown document. The document view is separate from the index. Rules includes the built-in board-maintenance switch; disabling it does not disable project-native rules or authorize unrelated actions. A board is optional.

## Activity, notifications and usage

**Chat appearance (0.26.8):** Settings → Appearance → Chat edge fade adjusts the opacity at both transcript edges from 0 (off) to 100% (the current default). It is saved on this device, shared by desktop/mobile layouts, and leaves transcript spacing unchanged. Reading and forced-colors modes keep the text unfaded.

**Unreleased:** saved repository notes can start [isolated task runs](TASK-PIPELINE.md),
with their own chat, pinned diff, verification commands and human approval. Miro AI
read/write access has a [separate setup](MIRO-AI.md).

Chat run states and requests for input remain visible in the chat list. The in-app Inbox, its shortcuts and board-notice polling are removed; existing private records are retained for host compatibility.

Enable chat notifications in settings and grant Android's notification permission. The native background watcher can report completion, errors and questions while a host connection is available. Battery restrictions or a stopped app can delay delivery. This is not a hosted push service. This is separate from the removed in-app Inbox. Miro notifications are not imported.

The unreleased host journal retains up to 1,000 run events for seven days. Windows and
Android remember their cursor, catch up after reconnect and open the exact job/chat from
an alert. For runs started outside Pocket Code, only completion/stopped events supported
by the transcript monitor are available; error/question events cover Pocket Code jobs.

**Usage** shows the windows and reset times reported by the provider. The small ring near the composer summarizes the limiting applicable allowance. Missing or stale data is unavailable, not an invented 100% balance. Copilot capability coverage differs from Claude/Codex.

<a id="updates"></a>
## Updates

1. Open **Settings → Updates** on either device and check for updates through the PC.
2. The host reads release metadata and downloads verified packages. A compatible PC update restarts when active work permits it.
3. Android downloads the matching APK from the connected PC. Confirm installation in the Android installer; silent APK installation is not supported.
4. Reopen/reconnect after installation. Keep the PC available until transfer completes.

The phone does not independently install a PC update or transfer credentials to GitHub. Installation preserves application data; **Disconnect and forget** is separate. An old client that cannot understand the current update source can be upgraded once by installing the released APK over the existing app. See [troubleshooting](TROUBLESHOOTING.md).

## Settings and account separation

Appearance controls theme, text/UI size and board grid spacing. Diff size is independent. Account settings show provider login/server state and logout. Signing out of an AI provider does not revoke a paired phone; disconnecting a phone does not sign out of the provider.

**Disconnect and forget** is at the bottom of the main mobile settings index. It clears that saved connection and related caches. Use the PC device list to revoke another device. Never paste tokens into chats or screenshots.

Jira settings and compatibility endpoints remain, but the old Tasks/Jira workflow page and WorkSpace administration are no longer primary navigation. Miro connects in its own settings category and retains its own authentication and access rules.
