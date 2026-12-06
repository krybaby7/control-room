# Local repository companion

This optional Node 24 companion lets the private Control Room browser request a
finite read-only analysis of explicitly registered local Git repositories. It
does not install a background service, modify a repository, or activate the
general agent executor, telemetry bridge, provider sync, trading or alerts.

Start from this checkout using the existing Node 24 runtime:

```powershell
node companion/cli.mjs --repo C:\ABSOLUTE\REPOSITORY --state-dir C:\PRIVATE\ControlRoomCompanion\reports
```

Repeat `--repo` for another repository, or omit it and use **Add folder** on the
local companion page. That form takes a full existing Git repository root and
requires its own CSRF token plus the exact local Origin. The hosted site cannot
register paths. Roots persist privately in `repositories.json`; subfolders,
symbolic links and UNC paths are refused. Open `http://127.0.0.1:4319/` locally
and copy the 256-bit pairing code into the existing private Control Room site.
The code stays in process memory and that local page; it is not logged, stored,
or put in URLs. It expires after 30 minutes. Use **Renew pairing code** locally
and pair again to reconnect; renewal is refused while an analysis is active.
completed reports remain in the explicitly selected private state directory.
Keep that directory private: reports contain repository paths and source-derived
descriptions. The local page shows registered names, the pairing code and local
forms. It is not frameable and loads no external assets. Ctrl+C stops a
foreground companion, cancelling its owned active analysis.

If the browser blocks Site-to-loopback requests, use **Analyze read-only with
gpt-6.1-sol** on the local page. The same bounded execution runs once, with a
local Origin and CSRF guard. The status page refreshes status only. Download its
completed analysis JSON, choose a project under **AI project analysis** in
Control Room, and use **Import helper report**. Import validates the report and
saves through the existing signed-in owner command; it never starts AI. A
reused run ID with different report contents is rejected. This fallback was
added after the Codex in-app browser's direct connection failed before reaching
the local helper; direct pairing must be verified separately in other browsers.

Only `https://adami-project-control-center.roundmoth32.chatgpt.site` is admitted
as browser Origin. Every API request needs `Authorization: Bearer <code>`;
preflight is the browser's unauthenticated CORS negotiation, not API access.
Host must exactly match the bound `127.0.0.1` address and port. The companion
does not bind LAN interfaces. Pairing is a user-session capability, not a defense
against another malicious process already running as the same Windows user.

## What gets analyzed

The companion reads current tracked files including edits and nonignored safe
untracked files. It creates an independent in-memory text snapshot and content
hash manifest; it never creates Git worktree links or copies `.git`. Links,
hidden files, instruction files such as AGENTS/SKILL/CLAUDE, dependency/build
directories, credentials/auth files, binary files, detected credential text and
files larger than 128 KiB are excluded. Limits are 2,000 files, 8 MiB selected
text and a 190 KB manifest/excerpt bundle. Secret filtering is heuristic and
cannot recognize every private value. Review the repository selection before
requesting analysis; selected source excerpts are sent to Codex under the
existing ChatGPT subscription.

Codex receives only the supplied bounded excerpts in its prompt. Its working
directory is a new empty temporary directory. Shell, multi-agent, plugins,
skill search, images and web search are disabled, and user configuration and
host skill discovery are ignored. Native read-only sandboxing remains enabled.
The exact model is `gpt-6.1-sol`, medium effort; there is no substitution or API
key fallback. Missing independently observed model identity stays null.

The current desktop-bundled Codex is discovered before PATH copies and checked
using version/help and `login status`, requiring `Logged in using ChatGPT`.
No login or global configuration is changed. Windows requires an existing
PowerShell 7. The companion probes the existing Program Files installation,
Codex's existing bundled runtime and PATH; it never installs a runtime or changes
global PATH. Its fixed checked-in C# helper is compiled in memory
with Add-Type; no .NET SDK or installed helper binary is required. A suspended
Codex process is assigned to an owned Job Object before resume. Kill-on-close
owns cancellation and an active-process limit of one denies child creation.
This lifetime boundary does not replace the Codex native sandbox.

One analysis can run at a time, for at most 300 seconds with 2 MiB output.
Cancellation terminates the owned Job and requires confirmed process exit.
Missing confirmation fails closed. No automatic retries occur. A request UUID
is idempotent and remains associated with its original repository. Successful
reports are validated against the shared schema and exact selected file hashes
and citation line ranges, then saved locally. Restarted unfinished requests are
failed, never relaunched. A report is a proposed description, not independent
proof of runtime behavior, tests, task completion or deployment.

The companion never automatically starts a second CLI invocation. Codex may
internally retry network requests within that one invocation; the companion
does not claim provider billing idempotency.

## HTTP contract

- `GET /api/status`: version 1, registered repository key/name/head/dirty and
  optional active run. No absolute paths are returned.
- `POST /api/analyze`: exact `{repositoryKey, requestId}`; returns a run identity.
- `GET /api/runs/:id`: queued/running/completed/failed/cancelled and a completed
  report or bounded safe error.
- `POST /api/runs/:id/cancel`: cancels only the currently owned matching run.

Reports persist across reconnect so saving a completed report to Control Room
never requires another model call. They are not automatically sent to the Site;
the browser's explicit save flow handles that separate owner action.

Boundary tests (including synthetic Windows process ownership, no model calls):

```powershell
node --test tests/local-companion.test.mjs
```

## Recent local chat context

Before inference, the helper prioritizes concise user messages from each
reader's existing last-six-message window. Length and formatting are heuristics;
they cannot distinguish personally typed text from pasted text. Complete
ordinary user messages of at most 800 characters take priority. A nearby safe
preceding answer is included only for a context-dependent short instruction,
with at most 600 assistant characters per provider. Long prompts and code blocks
are deferred; if no concise user message qualifies, the latest safe user input
has a 1,000-character fallback preserving its beginning and end. Assistant-only
coverage is deferred. Unused budget stays unused.

This selection uses no model call. Selected text still consumes input tokens in
the existing single inference call. New coverage records identify the
`concise-user-first-v1` selection; older report metadata is never rewritten.

Analysis includes a small amount of recent project chat context by default: the
latest matching local Codex conversation and the latest matching local Claude
conversation, up to 4,000 characters combined. Only selected user and final
assistant text is eligible. Tool calls, tool outputs, reasoning, system/developer messages,
unrelated histories and detected credentials are excluded. Filtering is
heuristic; it cannot recognize every private value.

These excerpts join the selected source pack in the existing single Codex model
call. The helper does not resume a previous chat, make an extra summarizer call,
or connect to ChatGPT or Claude cloud history. Missing, unreadable or filtered
local history is reported as incomplete coverage, not successful access.

New reports show each provider's coverage, recorded activity time, included
message and character counts, and whether the excerpt was truncated. The report
records bounded provenance rather than raw transcripts or local session paths.
Earlier reports remain valid and display: "Chat context was not recorded for
this report." Chat-derived descriptions remain historical context requiring
review, not proof of current source behavior or completed work.

## Personal PC connection

When the owner private connection is configured, the same launcher also starts
an outbound HTTPS connector to the fixed private Control Room Site. The dashboard
can then queue an explicit native Windows folder chooser and one finite analysis
using the selected existing Codex or Claude Code subscription login. Reports are
returned and saved automatically to the original selected project. Browser
loopback access, port entry, pairing-code entry and JSON report imports are not
part of this personal connection flow. The legacy local page remains available.

The private connection file is CurrentUser DPAPI encrypted under
`%LOCALAPPDATA%\ControlRoomCompanion\personal-connection.dat`, with the current
Windows user and SYSTEM as the directory ACL principals. Credentials are provided
through the owner provisioning flow, never command-line arguments or logs.
`install-personal-companion.ps1` registers only a per-user Startup shortcut and
`controlroom://open` launcher; it requires the existing reviewed package and
PowerShell 7 and does not install a service or obtain other users' credentials.

The folder chooser opens only for a queued owner Browse action while the PC is
signed in. Cancellation and a finite two-minute selection deadline do not start
inference. Only validated exact local Git roots enter the private registry;
absolute paths are never returned to the Site. A shared inference slot prevents
the legacy and personal interfaces from starting simultaneous model processes.
A lost response retries delivery of the saved receipt/report, never analysis or
folder selection. Restarted unfinished jobs are reported as interrupted.
Completed reports retain private UUID report backups. After acknowledged
delivery, the request journal keeps a compact identity marker so an old request
cannot run again; report bodies do not accumulate in that journal. Capacity is
checked before starting another operation and before replacing the journal.
Provider availability is a cached CLI/authentication readiness probe, not proof
that inference or cloud chat access succeeded. No additional AI summarizer or
watcher is started. New analyses still require the owner's explicit action.

Claude preserves the model saved in the personal `.claude/settings.json` by
reading a bounded regular file and copying only its validated model value into
the fixed safe settings. Other personal settings are ignored. Missing model
configuration uses the subscription default; unsafe configuration fails closed.

## Project sync

Home → **Sync now** enables ongoing collection for connected projects with registered PC folders. Use **Sync project** to pilot one project first. The companion looks at selected local Codex and Claude Code history on startup and periodically. A recorded turn checkpoint prioritizes checking for a new briefing when a project's existing Keep current policy permits it. A manual sync updates the session and Git facts even while the model is disabled. Briefing limits and provider policies still apply.

On Windows, update the companion from the published site's **Download the PC app** using `install-personal-companion.ps1`. Close the old process before launching the reviewed package. The current-user connection, registered folders and private state remain in the existing profile. Open the project in Control Room to confirm the PC check-in and sync time. The iPad and phone use the same private Site sign-in.

The PC keeps source transcripts in the providers' existing locations, a bounded resume index, and a private persistent outbox for undelivered observations. The Site receives session IDs, timestamps and available Git attribution, together with the local checkout and separately observed GitHub refs. An inaccessible provider or GitHub repository appears as incomplete. Old or deleted transcripts cannot be reconstructed from the index. GitHub comparison requires verified live refs, with the signed-in GitHub CLI available as a fallback for private repositories. Seeing the same commit can coexist with uncommitted PC changes and is distinct from inclusion in the GitHub default branch.

Protocol 2 publishes authorized completed briefings as normal evidence versions with the dashboard closed. A missed response retries delivery of the original report. The owner's backup can retain observations; restore clears their live grants, as does disconnect. The existing briefing path remains available to protocol 1 clients.

## Project briefings

A briefing is a short plain-language status report for the owner, written by
Codex or Claude Code on this PC from a bounded evidence pack the companion
assembles itself: recent commits on local branches, one `git fetch --prune`
of `origin` (using this PC's existing Git credentials, never prompting), the
cloud branches and pull requests that fetch reveals (pull requests only when a
signed-in GitHub CLI is installed), uncommitted changes, and the last few local
Codex and Claude Code chats for each of up to four project folders, including
the owner's own turns and cloud owner-turn handoffs recorded in those repositories.
The server projects the project's folder list and verbatim framing. Milestone
and task records travel only after explicit project opt-in, off by default;
the companion never reads workspace data itself. One ledger and map cover the
whole project, with folder-labelled evidence and globally ordered owner sessions.

Evidence is clipped (14 days, 24 branches, 160 commits, 5 chats per provider,
10 messages per chat, 160 KB in all), credential-looking text is dropped and
local paths are redacted before the single model call. The model receives no
tools. Its JSON answer is validated against the shared briefing contract and
must stay within 32,200 characters and 55,000 bytes. Version 4 records identities
and final coverage for every folder; saved versions 1–3 project on read. The briefing is delivered through the same
personal channel as analyses and saved as immutable evidence. Protocol 2 can
save it with the dashboard closed. The private backup under the state directory keeps a copy.

**Keep current.** When the owner switches it on for a project, the server
records a policy (provider, minimum interval). While the companion is idle it
checks, at most every ten minutes, whether the combined folders' work fingerprint
(heads, remote refs after fetch, uncommitted paths, chat recency) changed.
Only then, and only after the owner's minimum interval, does it ask the server
to admit one automatic briefing. The server re-checks the policy, projects the
current framing and folder list and claims the request; the companion then runs it like any other job.
Switching the policy off stops admissions immediately. Nothing in a briefing
accepts tasks, approves execution or spends.
