# Intention-led project synchronization

**Goal**. Show a current project briefing, independent PC and GitHub states, and owner-led changes in direction without requiring an open browser.

**Architecture**. Use the existing Windows companion and authenticated personal PC channel. An owner-initiated sync authorizes collection for the selected mapped projects. The PC retains source history and checkpoints. The Site stores the latest bounded operational observation in the existing personal PC record and saves completed briefings as versions of project evidence. A sync does not change planning records.

**Model configuration**. The runtime accepted exact `gpt-6.1-sol` requests for implementation workers `/root/implementation_worker`, `/root/git_observation`, and `/root/briefing_publication`. The integrator owns shared contracts, packaging, retention, and the dashboard.

- [x] Validate bounded sync observations, grant scope, retry identity, backup behavior and compatibility with companion protocol 1.
- [x] Collect both local providers and compare registered Git directories with verified GitHub refs. Preserve worktree, branch and commit provenance when observed.
- [x] Show per-project freshness and link observations to the existing intention-led briefing. Manual sync checks Git and sessions even with automatic analysis off.
- [x] Publish completed authorized briefings idempotently server-side. Keep automatic inference off unless the owner has enabled a briefing policy for that project.
- [ ] Run the exact-source tests, Windows companion package checks and isolated failure tests. Record hosted, provider and device acceptance independently.

A read-only Windows dry run found locally retained activity from both providers for the same registered folder. A live GitHub ref read returned the current default commit and correctly identified the local implementation branch as unpublished at the time of the check. No model was invoked. The first hosted acceptance run uses one real project and both coding tools. Keep transcripts local. An owner can activate other mapped projects with the portfolio Sync now control. The Windows session must be signed in. The public repo never contains owner runtime data or any source chat text.
