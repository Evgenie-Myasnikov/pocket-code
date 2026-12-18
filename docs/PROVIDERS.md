# Providers and accounts

[Documentation](README.md) · [Русский](PROVIDERS.ru.md)

## Four different connections

| Connection | What it authorizes | Where it is managed |
| --- | --- | --- |
| Pocket Code QR pairing | Your phone's access to this PC host | QR page and phone connection settings |
| Claude, Codex or Copilot account | Model requests and provider tools | Native tools on the PC; Copilot also has a launch-login button in the app |
| Jira connection | Reading issues and permitted workflow actions | Shared PC Jira connection, exposed from the QR page and app settings |
| GitHub CLI account | PR publication and repository access used by host features | `gh` on the PC |

Pairing does not sign you into the other services. A GitHub CLI login alone is not proof of Copilot entitlement. A Claude Atlassian authorization does not automatically authorize a separate direct MCP client.

## Claude

The composer loads the installed Claude Code catalog. Aliases show their resolved version when reported. **Other version…** accepts an explicit provider-qualified ID; the account still decides model access. Selection survives reload. Discovery submits no model prompt and closes its metadata process. When discovery fails, aliases and manual IDs remain. Runtime version in account settings is separate from model version. See [Claude model configuration](https://code.claude.com/docs/en/model-config).

**Since 0.26.6:** resolved aliases no longer generate duplicate model entries. Claude effort appears only when the SDK advertises supported levels for that model; the host validates the selection before starting work. Unknown/manual models and fallback catalogs expose no inferred effort choices. Claude and Codex choices are stored separately. See [Claude effort](https://platform.claude.com/docs/en/build-with-claude/effort).

Sign in to Claude Code on the PC, then choose **Claude** in Pocket Code. The app uses the Agent SDK for structured chats and supported local Code histories. Ordinary cloud-only Claude conversations are not imported.

Send messages and attachments, expand tool actions, answer approvals/questions and stop a running turn from its chat. A follow-up can be sent while work runs. The request budget in settings belongs to the Claude path; it is not a universal account balance or a Codex/Copilot budget.

When a connector operates through the existing Claude CLI path, it can consume Claude usage. The app no longer exposes a separate Live chat/Terminal navigation entry; legacy host endpoints remain for older clients.

## Codex

Sign in to Codex on the PC and select **Codex**. Models and reasoning-effort choices come from the installed runtime. The picker hides models marked Legacy, GPT-6.2-Astra and the GPT-6.0 family (including IDs such as `gpt-6-astra`). Effort is remembered per model and applies to the next message.

An existing Desktop conversation can be readable while another process owns its writer lock. Finish its desktop work and release the conversation before continuing it from the phone. Pocket Code does not remove lock files or close Desktop for you. A rejected message remains recoverable and is not silently resent.

**Settings → AI accounts** offers:

| Access | Behavior |
| --- | --- |
| Full access | Mobile default: commands and file operations without approval prompts or the project sandbox. Native policies still apply. |
| Ask for approval | Project sandbox with interactive approvals. |
| Approve for me | Native Codex automatic approval review, with the project sandbox. |

The question-mark control explains the setting. Changing access applies to subsequent work, not an already running turn. Jira reviewer/QA workflows retain their read-only behavior.

### Persistent mode (0.29.23)

Select **Codex → GPT-6.3 Astra** and press **∞** beside reasoning effort. You can also select **Persistent** from the effort list (**Длительная работа** in the Russian interface of 0.29.22). Only models that advertise this setting offer it. The choice is saved per model on this device. Press **∞** again to switch back or pick another effort.

Describe the outcome, how to verify it and when to stop. The installed Codex runtime can give a task up to 24 hours and can finish earlier. Usage limits may be reached sooner. Keep the PC awake with the host running. Access rules and approvals still apply.

While the task runs, the chat shows **∞ Persistent** and elapsed time. **Resting until** shows when Codex expects to resume a check. You can send more instructions during the wait or press Stop. A lost connection shows an unknown status. See [OpenAI’s guide to long-running work](https://learn.chatgpt.com/docs/long-running-work?surface=app).

### Recordings and interactive results (0.29.22)

Select a compatible model such as GPT-6.3 Astra and choose **+ → Video and audio**. Open a recording to check it before sending. Pocket Code transfers MP4, WebM and supported audio files in chunks up to 512 MB per recording. Codex needs Video Understanding enabled for video analysis. Audio goes to models that advertise audio input. The provider may impose additional limits.

When offered by Codex, **Fast** applies to one turn. Check the usage notice before selecting Fast.

Ask the agent to save the output in the project and include a Markdown link to a file such as `demo/movie.mp4` or `demo/index.html`. Choose **Play**, **Start** or **Open** under the answer. **Results** also lists recordings and web apps. A folder link ending in `/` opens its `index.html`. Start previews local HTML with directly referenced scripts, styles and images from that folder or its subfolders. External dependencies, shell commands and development servers are outside the preview. On Android with the native bridge, scripts stay disabled.

## GitHub Copilot

1. Select **Copilot** and open **Settings → AI & workspace**.
2. The host checks for an existing Copilot sign-in.
3. If required, choose **Connect GitHub Copilot**. Complete the native GitHub sign-in in the browser on the PC.
4. Return to Pocket Code and check the connection. Available models come from the runtime.

Credentials stay with the native PC tool. Command/file permissions and supported clarification questions appear in the chat. Copilot does not reuse the Codex Full access setting. A follow-up is queued through the Copilot session; do not assume it immediately interrupts the current action. Subscription-limit display and subagent context do not have the same coverage as Claude/Codex.

The setup installs the bundled Copilot SDK/runtime. Successful installation is separate from GitHub sign-in and Copilot entitlement.

## Jira is independent of the task AI

The old Jira Tasks page is retired from current navigation. The connection and compatible host APIs remain for existing clients.

The PC has **one selected Jira connection**. In the QR page choose **Jira · Connect / Settings**, or open Jira settings in the app. Use the existing Claude connection, or the direct Atlassian MCP path through Codex with its own authorization. Selecting Claude, Codex or Copilot to execute a task does not switch the Jira account.

The direct MCP path calls available Jira tools without a model turn. The existing Claude path can use model inference. There is no silent account fallback. Atlassian can require site-administrator approval even when another client already works. Finish active work before changing the shared connection.

## Limits and concurrency

The usage screen shows reported windows and reset times for Claude/Codex. The small ring near the composer summarizes the lowest applicable remaining allowance. Missing data is **unavailable**, not zero consumption; provider plans and runtime support determine which windows exist.

**Since 0.26.6:** out-of-range percentages are rejected rather than clamped; failed refreshes and snapshots older than two minutes do not display an apparently current allowance. The ring is account quota, not conversation context capacity. Open it for separate reported windows and reset times. Real-account availability still depends on the installed runtime and login.

Pocket Code sets no concurrency cap on separate Codex chats. Each chat accepts one active turn and has its own stop action. Provider limits and available PC resources still apply. Claude, Copilot and Gemini each allow up to three simultaneous jobs. Use separate worktrees to isolate file edits.
