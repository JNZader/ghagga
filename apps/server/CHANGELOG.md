# @ghagga/server

## 3.4.0

### Minor Changes

- 89b2f6e: Add an `openai-compatible` LLM provider that calls any OpenAI-compatible chat API with a base URL, an API key, and a model. `groq` stays as a deprecated alias pinned to the Groq API and `GROQ_API_KEY`.

### Patch Changes

- Updated dependencies [10fc417]
- Updated dependencies [e8e9bf2]
- Updated dependencies [89b2f6e]
- Updated dependencies [3201d18]
- Updated dependencies [ea9c45a]
- Updated dependencies [52675d1]
- Updated dependencies [37cbf88]
- Updated dependencies [b7ee6ba]
- Updated dependencies [11113f5]
- Updated dependencies [13de2ca]
- Updated dependencies [a668af2]
  - ghagga-core@3.10.0
  - ghagga-db@3.10.0
  - ghagga-forge@3.10.0
  - @ghagga/types@3.1.0

## 3.3.0

### Minor Changes

- 5e647bb: Review comments now post inline only for critical and high findings. Each inline comment includes a collapsed "How to verify" section and a collapsed prompt an AI agent can use to fix the finding. The summary comment is still posted and, when a previous review exists, lists findings that have disappeared since then. The summary itself continues to be edited in place.
- 2c35f26: The GitHub App publishes a `ghagga/security` check run. It fails when a security finding is at or above a configurable threshold (default: critical) and stays failed on that commit until a later review no longer contains the finding. The App also uploads a SARIF report to GitHub code scanning. `checks: write` and `security_events: write` are required, and adding them asks existing installations to re-consent.
- 28b5d39: Config, lenses, and the dependency graph are read only from the default branch or a protected branch. `ghagga/graph` was an unprotected orphan branch; it is used only when that branch is protected, and a graph file on the default branch is preferred. `ghagga review --pr` and `--mr` do not load `.ghagga.json`, `.ghagga/lenses`, or `.ghagga/graph.json` from the pull request head. A fork or an author without write permission cannot supply those inputs.

### Patch Changes

- Updated dependencies [5e647bb]
- Updated dependencies [2c35f26]
- Updated dependencies [79d57b3]
- Updated dependencies [c0314f5]
- Updated dependencies [28b5d39]
  - ghagga-core@3.9.0
  - ghagga-db@3.9.0
  - ghagga-forge@3.9.0
  - @ghagga/types@3.0.11

## 3.2.4

### Patch Changes

- Updated dependencies [d9827d0]
- Updated dependencies [97ee9af]
- Updated dependencies [97a5c74]
- Updated dependencies [07a06f8]
- Updated dependencies [455967a]
- Updated dependencies [0ebccde]
  - ghagga-core@3.8.0
  - ghagga-db@3.8.0
  - ghagga-forge@3.8.0
  - @ghagga/types@3.0.10

## 3.2.3

### Patch Changes

- Updated dependencies [870b616]
  - ghagga-core@3.7.1
  - ghagga-forge@3.7.1
  - @ghagga/types@3.0.9
  - ghagga-db@3.7.1

## 3.2.2

### Patch Changes

- Updated dependencies
  - ghagga-core@3.7.0
  - ghagga-db@3.7.0
  - ghagga-forge@3.7.0
  - @ghagga/types@3.0.8

## 3.2.1

### Patch Changes

- Updated dependencies [48ebc73]
  - ghagga-core@3.6.1
  - ghagga-db@3.6.1
  - ghagga-forge@3.6.1
  - @ghagga/types@3.0.7

## 3.2.0

### Minor Changes

- Opt in to `/ghagga explain` from repository and installation settings (`explanationsEnabled`), and publish progress replies on their own channel (#445).

### Patch Changes

- Updated dependencies
  - @ghagga/types@3.0.6
  - ghagga-core@3.6.0
  - ghagga-db@3.6.0
  - ghagga-forge@3.6.0

## 3.1.1

### Patch Changes

- Updated dependencies
  - ghagga-core@3.5.0
  - ghagga-db@3.5.0
  - ghagga-forge@3.5.0
  - @ghagga/types@3.0.5

## 3.1.0

### Minor Changes

- 1f62ef2: Add a reaper that recovers issue-triage drafts stuck in `APPROVED` after a poster process crashed between posting the GitHub comment and recording it. A per-draft HTML marker (`<!-- ghagga-issue-draft:{id} -->`) is embedded in the posted comment so the reaper can correlate exactly; on each tick it lists the issue's comments and, if the draft's marker is found on an app-bot-authored comment, records it as `POSTED` (never re-posting), otherwise releases the claim back to `DRAFT` for a human to retry. Read failures skip (never act on an ambiguous read). Runs as a self-guarded `setInterval` in the issue-analysis worker; tunable via `ISSUE_DRAFT_REAPER_ENABLED` / `ISSUE_DRAFT_REAPER_INTERVAL_MS` / `ISSUE_DRAFT_REAPER_STALE_MS`, and `GITHUB_APP_SLUG` for exact bot-author verification.

### Patch Changes

- Updated dependencies [fefa99e]
- Updated dependencies [56dca64]
- Updated dependencies [8411136]
- Updated dependencies [a1239d3]
- Updated dependencies [fdfacff]
- Updated dependencies [089a5b6]
- Updated dependencies [91930f4]
- Updated dependencies [8f11441]
- Updated dependencies [bbdd7a4]
- Updated dependencies [a86a886]
- Updated dependencies [3a25d6f]
  - ghagga-core@3.4.0
  - ghagga-db@3.4.0
  - ghagga-forge@3.4.0
  - @ghagga/types@3.0.4

## 3.0.3

### Patch Changes

- Updated dependencies
- Updated dependencies [8989e0d]
  - ghagga-core@3.3.0
  - ghagga-forge@3.3.0
  - @ghagga/types@3.0.3
  - ghagga-db@3.3.0

## 3.0.2

### Patch Changes

- Updated dependencies [8cc5cdd]
  - ghagga-core@3.2.0
  - ghagga-db@3.2.0
  - ghagga-forge@3.2.0
  - @ghagga/types@3.0.2

## 3.0.1

### Patch Changes

- Updated dependencies [a2a537e]
  - ghagga-forge@3.1.0
  - ghagga-core@3.1.0
  - @ghagga/types@3.0.1
  - ghagga-db@3.1.0

## 2.8.2

### Patch Changes

- Updated dependencies [2c4480b]
- Updated dependencies [e1fbfad]
- Updated dependencies
  - ghagga-core@3.0.0
  - ghagga-db@3.0.0
  - @ghagga/types@2.8.2
