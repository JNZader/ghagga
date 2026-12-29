<p align="center">
  <img src="assets/logo.svg" alt="GHAGGA Logo" width="180" height="180" />
</p>

<h1 align="center">GHAGGA: AI code review that runs static analysis first and remembers your project</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/ghagga"><img src="https://img.shields.io/npm/v/ghagga?color=blue" alt="npm version" /></a>
  <a href="https://github.com/JNZader/ghagga/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/JNZader/ghagga/ci.yml?branch=main&label=CI" alt="CI status" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT" /></a>
</p>

<p align="center">
  <a href="https://ghagga.javierzader.com/"><strong>Website</strong></a> ·
  <a href="https://ghagga.javierzader.com/docs/"><strong>Documentation</strong></a> ·
  <a href="https://ghagga.javierzader.com/app/"><strong>Live Dashboard</strong></a> ·
  <a href="https://www.npmjs.com/package/ghagga"><strong>npm</strong></a> ·
  <a href="https://github.com/apps/ghagga-review/installations/new"><strong>Install GitHub App</strong></a>
</p>

Read this in: [English](README.md) · [Español](README.es.md)

---

## The problem

Reviewing every pull request by hand doesn't scale, and handing the diff to an LLM has two recurring problems: the model spends attention on lint, style and known vulnerabilities that deterministic tools already catch, and it starts from zero on every PR because it doesn't remember the decisions, patterns and bugs found in earlier reviews.

## Context

GHAGGA is a personal project inspired by [Gentleman Guardian Angel (GGA)](https://github.com/Gentleman-Programming/gentleman-guardian-angel) and [Engram](https://github.com/Gentleman-Programming/engram) by Gentleman Programming.

The same review engine is delivered four ways: a hosted **GitHub App**, a **GitHub Action**, a **CLI** on npm for local pre-push review, and a **self-hosted** Docker stack.

## How it works

Every review goes through the same pipeline, whichever way it is started:

1. **Read and prepare the diff.** GHAGGA validates the diff, filters generated or irrelevant files, detects the tech stacks and sets a token budget.
2. **Static analysis first (layer 0).** A registry of 19 deterministic tools runs before any LLM call (7 always on, 12 turned on automatically by stack). Their findings go into the review prompt, so the model can focus on logic and architecture. Built-in migration, resilience, performance, and CI/CD scanners also run on the diff and need no extra binary.
3. **Memory search.** Relevant observations from earlier reviews (decisions, patterns, bugfixes, architecture) are pulled from project memory and added as context.
4. **AI agents.** One of 6 orchestration modes runs, from a single pass (`simple`) to multi-agent fan-out with lenses (`fan-out`, `hybrid-4r`). Models are reached through `gateway` ([mcp-llm-bridge](https://github.com/JNZader/mcp-llm-bridge)), `openai-compatible` (any OpenAI-compatible chat API; `groq` is a deprecated alias), `cli-bridge` (local CLIs) or `ollama`.
5. **Publish and learn.** Findings are merged into one result and posted on the pull request: inline comments only for critical and high findings, plus a summary comment that is edited in place. On the GitHub App, GHAGGA also publishes a `ghagga/security` check run and uploads a SARIF report to GitHub code scanning. Significant findings are saved to memory for the next review, after a privacy filter removes secrets.

```mermaid
flowchart LR
  DIFF["diff"] --> PREP["prepare & token budget"]
  PREP --> SA["static analysis<br/>19-tool registry"]
  SA --> MEM["memory search"]
  MEM --> AGENTS["AI agents<br/>6 modes"]
  AGENTS --> PUB["PR comments · security check · SARIF"]
  AGENTS --> SAVE["persist memory<br/>(secrets redacted)"]
```

## Features

### Ways to run GHAGGA

The same review engine is available through four channels:

| Channel | How it runs | What you get |
| --- | --- | --- |
| **GitHub App** (hosted) | Reviews pull requests automatically when they are opened or updated. You can also re-trigger a review by commenting `ghagga review` on the PR | Summary comment, inline comments, `/ghagga explain`, the `ghagga/security` check run, SARIF upload to code scanning, and a dashboard to configure everything. Static analysis runs on your repo's own GitHub Actions runner through an inline workflow |
| **GitHub Action** | A step in your own workflow (`JNZader/ghagga@v3`) | Review comment on the PR, review memory cached between runs with `@actions/cache`, and `status` and `findings-count` outputs for later steps |
| **CLI** (`npm install -g ghagga`) | Locally, before you push | Review of local or staged changes, posting to GitHub PRs (`--pr`), GitLab MRs (`--mr`) or a GitHub issue (`--issue`), SARIF/JSON/Markdown output, git hooks, health, audit, dependency graph, memory, triage, dismissals and feedback |
| **Self-hosted** (Docker Compose) | Your own server, worker, PostgreSQL and Redis, with your own GitHub App | The GitHub App experience and the dashboard on your own infrastructure |

### Review modes and lenses

Six modes let you trade cost for depth:

| Mode | How it works | Relative LLM calls | Best for |
| --- | --- | :--: | --- |
| `simple` | A single LLM pass | ~1x | Small PRs, fast feedback |
| `consensus` | 3 stances (advocate / critic / observer) plus an algorithmic vote | ~3x | Approval decisions that need high confidence |
| `fan-out` | 5 built-in lenses (security, performance, error handling, typing, accessibility) in parallel, merged by severity. A resilience lens is added only when the diff touches network calls, queues, or workers | ~5x | Broad coverage by category |
| `workflow` | 5 specialists in parallel (scope, coding standards, error handling, security, performance) plus a synthesis step | ~6x | Thorough reviews from several angles |
| `diagnostic` | 1 to 5 ranked hypotheses about possible bugs, each with verification steps and a confidence level | varies | Digging into suspicious changes |
| `hybrid-4r` | `fan-out` with `pinLensesToFirst` forced on, so every lens uses the first provider in the chain | ~5x | Keeping all lenses on one engine while contrarian and refuter voices use others |

- **Custom lenses.** Add your own lenses with `--lenses` and `--lens-dir` (default directory `.ghagga/lenses/`).
- **Contrarian and refuter voices (opt-in).** `contrarianCount` adds unlensed voices that review the whole diff. `refuterCount` adds voices that try to refute critical findings; a finding refuted by 2 of K votes is marked as refuted and stays in the comment inside a collapsed block, with the reason.
- **Multi-engine voting.** In the CLI, a `providerChain` in `.ghagga.json` sends each voice in `consensus` or `fan-out` to a different engine through mcp-llm-bridge, so the votes come from different models.
- **Commit anchor.** `--anchor <sha>` fails the review before it starts unless HEAD is that commit, so a review never runs on the wrong revision.

The "relative LLM calls" column comes from the previous README. It counts LLM calls compared with `simple` and is not a measured spend.

### Static analysis (layer 0)

Deterministic tools run before any LLM call, and their findings are added to the review prompt. All tools are optional: if one isn't installed, it is skipped and the review continues. `--quick` runs static analysis only, with no LLM.

| Stack | Tools | What they check |
| --- | --- | --- |
| Always on (7) | Semgrep | Security patterns |
| | Trivy | Vulnerable dependencies (SCA) and licenses |
| | Gitleaks | Leaked secrets |
| | ShellCheck | Shell scripts |
| | CPD | Duplicated code |
| | markdownlint | Markdown documentation |
| | Lizard | Cyclomatic complexity |
| Python | Ruff, Bandit | Linting, Python security |
| Go | golangci-lint | Go code analysis |
| JavaScript / TypeScript | Biome | Linting |
| Rust | clippy | Linting |
| Java | PMD | Code quality |
| PHP | Psalm | Static analysis |
| Docker | Hadolint | Dockerfiles |
| GitHub Actions | zizmor | Workflow security |
| PostgreSQL migrations | Squawk | Risky PostgreSQL migration statements |
| GitHub Actions | actionlint | Workflow syntax and expressions |
| Via MCP | SonarQube | SonarQube issues, only when an MCP server is configured |

That makes 19 tools: 7 always on and 12 turned on automatically by stack. Built-in scanners still check migrations, CI weakening, resilience, and performance when those optional binaries are absent. You can force tools on or off with `--enable-tool` / `--disable-tool`, or with `enabledTools` / `disabledTools` in `.ghagga.json`. You can also add your own Semgrep rules with `customRules`.

### Project memory

- **Search before, save after.** Before a review, relevant observations from earlier reviews are added to the prompt. After it, significant findings are saved as one of 7 typed observations (`decision`, `pattern`, `bugfix`, `learning`, `architecture`, `config`, `discovery`), with deduplication.
- **Decay.** Old observations lose strength, so they drop out of the context instead of staying there forever.
- **Semantic search (opt-in).** With an embedding provider (`openai-compatible` API or a `local` model), keyword and vector candidates are combined, so memory can find observations that use different words for the same idea. Without a provider, search stays keyword-only. `ghagga memory backfill` embeds older observations.
- **Versioning.** Branch, snapshot, merge and rollback over memory, git-style, with detection of contradictory observations during a merge.
- **Backends.** PostgreSQL (`tsvector`) on the server, SQLite (FTS5) in the CLI and the Action, or Engram over HTTP.
- **Manage it from the CLI or the dashboard.** `ghagga memory list | search | show | delete | stats | clear | backfill`, or the dashboard's Memory page (search, filters, stats and deletion with progressive confirmation).
- **Secret redaction.** 25 patterns remove API keys (Anthropic, OpenAI, AWS, Google, SendGrid, Stripe), GitHub and GitLab tokens, npm tokens, Slack tokens, JWTs, PEM/SSH private keys, password assignments and passwords inside URLs before anything is written to memory.

### Code graph, blast radius and context

- **`ghagga index`** builds a dependency graph of the repo (`.ghagga/graph.json`) using SCIP indexers. It covers 8 languages: Go, TypeScript/JavaScript, Rust and Python are stable; Java and Kotlin are heavy because they need a build; C# and PHP are experimental. It detects projects in subdirectories.
- **Blast radius.** When the graph exists, the review narrows the scope to the files affected by the change, and review comments and the dashboard show a Mermaid diagram of the blast radius (changed files, their dependents and tests). Turn it off with `--no-blast-radius`.
- **Graph neighborhood.** A section in the prompt lists each changed file's direct importers, imports and exported symbols, so the model sees how the change connects to the rest of the code. Turn it off with `--no-graph-context`.
- **Symbol scoping.** tree-sitter extracts the changed symbols, so the review focuses on what actually changed.

### What the review posts

- **Summary comment** on the PR with a status (`PASSED`, `FAILED`, `NEEDS_HUMAN_REVIEW` or `SKIPPED`), a summary and the findings by severity. It is edited in place on each new review and, when there is a previous review, lists findings that have disappeared since then.
- **Inline comments only for critical and high findings.** Each one includes a collapsed "How to verify" section and a collapsed prompt that an AI agent can use to fix the finding.
- **Security findings with evidence.** A security finding must include source, path, missing guard and sink, each with file and line, before it is published as open. The security lens also reports reachability (`external`, `internal`, `unreachable`) and exploitability (`trivial`, `moderate`, `difficult`, `theoretical`).
- **`ghagga/security` check run** (GitHub App). It fails when a security finding is at or above a configurable threshold (critical by default).
- **SARIF.** The GitHub App uploads a SARIF report to GitHub code scanning, and the CLI can write SARIF with `ghagga review --output sarif`.
- **Cost footer.** The comment ends with the review cost calculated from token usage, with the measured input/output split when the provider reports it.
- **Concise output.** Every review voice gets a style directive for short, verdict-first findings. Turn it off with `--no-compress-output`.

### Learning from your feedback

- **`ghagga dismiss <hash>`** marks a finding so it doesn't appear in future reviews. Dismissed findings are added to the prompt as "do not suggest" examples.
- **`ghagga feedback <pr-url> <hash> <accepted|rejected|modified>`** records what you did with a finding, and `ghagga feedback rules` shows the improvement rules derived from that feedback.

### Project health, audits and git hooks

- **`ghagga health`** runs the always-on static tools locally, without authentication, and gives a score from 0 to 100 with a grade from A to F, the trend since the last run, and recommendations ordered by impact.
- **`ghagga audit`** runs a full-project security and code-quality audit. It can add an LLM executive report, or stay static-only with `--quick`, and can save the result to a history file.
- **Nightly health digest** (server, opt-in per repo). Every night at 03:00 UTC it publishes or updates an issue with the findings in the period counted by severity, the trend and the riskiest files.
- **`ghagga hooks install`** installs `pre-commit` (reviews staged changes) and `commit-msg` (validates the commit message format, with an optional LLM quality check) hooks.

### Issue triage

- **CLI: `ghagga triage`.** Code-aware triage for GitHub and GitLab issues: it locates the related code, can try to reproduce the issue in the live app with Playwright (`--reproduce`), checks for duplicates against earlier triaged issues in memory, and drafts a technical analysis and a reply for the client. Drafts wait in a local queue that you review from the CLI or a local web UI (`ghagga triage serve`). Nothing is posted until you run `approve`.
- **GitHub App: `/ghagga triage`.** A maintainer (`OWNER`, `MEMBER` or `COLLABORATOR`) comments it on a plain issue. The draft is approved or rejected on the dashboard's Issue Triage page. The docs mark this App path as release-blocked until the server is deployed and the `issues` permission is granted ([docs/issue-triage.md](docs/issue-triage.md)).

### Explanations: `/ghagga explain`

On the GitHub App, a repository that opts in accepts `/ghagga explain <question>` from a maintainer on a pull request and replies with an answer, without findings. It doesn't approve or request changes, it isn't a review mode, and it isn't available on GitLab ([docs/pr-explanations.md](docs/pr-explanations.md)).

### LLM providers

| Provider | How it reaches the model | Available in |
| --- | --- | --- |
| `gateway` | Through [mcp-llm-bridge](https://github.com/JNZader/mcp-llm-bridge), which centralizes credentials and routing. `ghagga login` saves this provider | App/dashboard, Action, CLI |
| `openai-compatible` | Any OpenAI-compatible chat API (Groq, OpenRouter, Together, DeepSeek, LM Studio, vLLM). Needs a base URL, an API key and a model. `groq` is a deprecated alias that uses `https://api.groq.com/openai/v1` and `GROQ_API_KEY` | App/dashboard, Action, CLI |
| `cli-bridge` | Local CLIs such as Claude, Codex, Gemini, Copilot or OpenCode | App/dashboard, Action, CLI |
| `ollama` | A local Ollama model, no API key | App/dashboard, Action, CLI |

On the server and the dashboard, an ordered **provider chain** acts as a fallback: if one provider fails, the next one is tried. Chains can be set per repo or globally for the whole installation.

### Dashboard

A web app with GitHub login:

- **Reviews:** review history and detail, including the blast-radius diagram.
- **Issue Triage:** approve, edit or reject triage drafts.
- **Memory:** browse, search and delete observations.
- **Settings and Global Settings:** provider chain, review mode, AI review on/off, static-analysis tool toggles, ignore patterns, PR explanations, per repo or for the whole installation.

### Configuration

- **`.ghagga.json`** in the repo root sets the mode, provider, model, enabled and disabled tools, custom Semgrep rules, ignore patterns, review level and provider chain. Priority: CLI flags > config file > defaults.
- **Review levels:** `soft` (only critical and high), `normal` (default) and `strict` (everything, including style and naming).
- **Ignore patterns:** lock files, `*.md`, `*.txt`, `.gitignore` and `LICENSE` are excluded from the diff by default, and you can add your own.
- **Trusted configuration:** config, lenses and dependency graph are read only from the default or a protected branch, not from the PR head, so a fork can't change how it is reviewed.

Full option lists: [Configuration](https://ghagga.javierzader.com/docs/configuration) · [CLI](https://ghagga.javierzader.com/docs/cli) · [GitHub Action](https://ghagga.javierzader.com/docs/github-action)

### Security

| Control | Implementation |
| --- | --- |
| Provider API keys | AES-256-GCM encryption at rest, per-installation keys |
| GitHub webhooks | HMAC-SHA256 with constant-time comparison |
| Runner callbacks | Per-dispatch derived HMAC secrets + embedded-timestamp TTL |
| Memory writes | Secret redaction (25 patterns) |
| Outbound gateway URLs | SSRF guard: IP-range + DNS validation when saving, re-validated when running |
| LLM prompts | Trust boundary: repo content, memory, prior findings and issue text are framed and sanitized as untrusted input |
| Job queue | Credentials never enter Redis payloads; workers re-fetch encrypted keys from PostgreSQL |
| Injected workflow | `permissions: contents: read`, secret masking, output normalization |
| Security test suite | Encryption tamper detection, HMAC correctness, no-secret-logging, no-eval, prototype-pollution checks |

Vulnerability reports: see [SECURITY.md](SECURITY.md).

## Stack, and what each piece is for

| Piece | What it is for |
| --- | --- |
| TypeScript (strict), pnpm + Turborepo | One language and one runtime for the whole monorepo (v1 needed three) |
| `ghagga-core` | The review engine: static-analysis registry, agents, memory and tree-sitter scoping. It knows nothing about HTTP or terminals |
| `ghagga-forge` | Forge-agnostic ports with GitHub and GitLab adapters, so the core doesn't know which forge it talks to |
| `ghagga-db` (PostgreSQL 16 + Drizzle) | Server-side storage: review history, memory with full-text search, AES-256-GCM encryption of provider API keys |
| SQLite (FTS5) | Local memory for the CLI and the Action, no server needed |
| Hono + BullMQ + Redis | Server API and async review jobs |
| React 19 + Vite + Tailwind 4 | Dashboard: provider chains, review history, memory browser |
| GitHub Actions (inline workflow) | In server mode, the heavy static analysis runs on the target repo's own runner, so the API server doesn't need analysis tools or extra RAM |
| Vitest + Stryker | Unit and integration tests, plus mutation testing on core, server and Action |

## In numbers

Measured on 2026-12-10 on `main` at `ea88fa8`, which is the v3.9.0 release.

| | Value | Source |
| --- | --- | --- |
| Published version | 3.9.0 on npm (`ghagga`, `ghagga-core`, `ghagga-db`, `ghagga-forge`), released 2026-11-26 | [npm registry](https://registry.npmjs.org/ghagga), [GitHub release v3.9.0](https://github.com/JNZader/ghagga/releases/tag/v3.9.0) |
| Tests | 7,830 passed, 4 skipped, in 371 test files (Vitest) | `pnpm exec turbo test` run locally on `main` |
| Static-analysis tools | 17 (7 always on, 10 auto-detected by stack) | `packages/core/src/tools/plugins/` |
| Review modes | 6 (`simple`, `workflow`, `consensus`, `diagnostic`, `fan-out`, `hybrid-4r`) | `ReviewMode` in `packages/core/src/types.ts` |
| Secret-redaction patterns | 25, applied before anything is written to memory | `packages/core/src/memory/privacy.ts` |
| Monorepo | 9 workspace packages (5 in `packages/`, 4 in `apps/`) | `pnpm-workspace.yaml` |
| Review quality (precision, recall, false positives) | [a medir: there is no published evaluation of review quality] | — |

## Limits

- **No quality benchmark.** There is no published measurement of how accurate GHAGGA's findings are or how many false positives it produces. The test suite measures that the code behaves as specified, not that the reviews are right.
- **Depends on the model and the static tools you have.** Which LLM you configure determines review quality, and each static tool is skipped if it isn't installed. SonarQube only runs in server mode, through an MCP server.
- **Explanations are GitHub-only and opt-in.** `/ghagga explain <question>` works on the GitHub App, in repositories where it is enabled. It is not accepted on GitLab merge requests ([docs/pr-explanations.md](docs/pr-explanations.md)).
- **v3.9.0 security features need new permissions.** The `ghagga/security` check run and the SARIF upload need `checks: write` and `security_events: write`, and existing GitHub App installations have to approve them again.

## Installation and usage

**GitHub App (hosted):** install the [App](https://github.com/apps/ghagga-review/installations/new), configure your provider chain in the [dashboard](https://ghagga.javierzader.com/app/), and open a pull request.

**GitHub Action:**

```yaml
# .github/workflows/ghagga.yml
name: Code Review
on:
  pull_request:
    types: [opened, synchronize, reopened]
permissions:
  pull-requests: write
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: JNZader/ghagga@v3
```

`@v3` is the moving major tag and currently points to v3.9.0. Pin `@v3.9.0` if you want an exact version.

**CLI** (requires Node.js >= 22.22.2):

```bash
npm install -g ghagga
ghagga login                    # GitHub Device Flow; saves provider "gateway"
ghagga review --staged          # review staged changes
ghagga review --mode consensus  # multi-agent vote
ghagga review --pr 42           # review a GitHub PR and post findings back
ghagga review --mr 42           # review a GitLab merge request and post findings back
ghagga review --output sarif    # SARIF output
ghagga health --top 10          # project health score
ghagga hooks install            # pre-commit + commit-msg hooks
```

**Self-hosted** (server, worker, PostgreSQL and Redis):

```bash
git clone https://github.com/JNZader/ghagga.git
cd ghagga
cp .env.example .env   # fill in the variables marked [REQUIRED]
docker compose up -d
```

Full setup guides: [Quick Start](https://ghagga.javierzader.com/docs/quick-start) · [GitHub Action](https://ghagga.javierzader.com/docs/github-action) · [CLI](https://ghagga.javierzader.com/docs/cli) · [Configuration](https://ghagga.javierzader.com/docs/configuration)

## Reference

### Architecture

A reusable core owns the review pipeline; thin adapters translate transport and IO. `ghagga-core` knows nothing about HTTP, dashboard auth or terminal rendering, and `ghagga-forge` keeps it from knowing whether it is talking to GitHub or GitLab.

```mermaid
graph TB
  subgraph Distribution["Distribution Layer"]
    Server["Server<br/>Hono + BullMQ"]
    Action["GitHub Action"]
    CLI["CLI"]
  end

  subgraph Worker["Async Worker"]
    BullMQ["BullMQ Worker<br/>Review Jobs"]
  end

  subgraph Inline["Inline Workflow (per target repo)"]
    InlineYml[".github/workflows/ghagga.yml<br/>injected by server"]
    InlineTools["Static Analysis<br/>on the repo's own runner"]
  end

  subgraph Core["ghagga-core"]
    SA["Static Analysis<br/>19-tool registry"]
    Agents["AI Agents<br/>6 review modes"]
    Memory["Memory<br/>Search / Persist / Decay / Versioning"]
    Scope["Scope<br/>Tree-sitter symbol extraction"]
  end

  subgraph Forge["ghagga-forge"]
    Ports["Forge-agnostic ports<br/>GitHub / GitLab adapters"]
  end

  subgraph DB["ghagga-db"]
    PG["PostgreSQL 16<br/>+ tsvector FTS"]
    Crypto["AES-256-GCM<br/>Encryption"]
  end

  Server -- enqueue --> BullMQ
  BullMQ --> Core
  BullMQ -- "inject + workflow_dispatch" --> InlineYml
  InlineYml --> InlineTools
  InlineTools -- "HMAC-signed callback" --> Server
  Action --> Core
  CLI --> Core
  Core --> Forge
  Core --> DB
```

The pipeline degrades gracefully: missing tools, unreachable memory or an unconfigured LLM never make a review fail outright.

### Monorepo

```text
ghagga/
├── packages/
│   ├── core/          # Review engine: agents, 19-tool registry, memory, tree-sitter scoping
│   ├── db/            # Drizzle schema, PostgreSQL queries, AES-256-GCM crypto, migrations
│   ├── forge/         # Forge-agnostic ports. Adapters: GitHub, GitLab
│   ├── triage-engine/ # Issue triage and reproduce
│   └── types/         # Shared API contracts
├── apps/
│   ├── server/        # Hono API + BullMQ workers + GitHub App integration
│   ├── action/        # GitHub Action runtime (SQLite memory via @actions/cache)
│   ├── cli/           # npm CLI: review, memory, hooks, health, audit, feedback
│   └── dashboard/     # React 19 SPA: provider chains, review history, memory browser
├── templates/         # Inline static-analysis workflow template
└── docs/              # Docsify manual, published with the landing by deploy-pages.yml
```

Published on npm: [`ghagga`](https://www.npmjs.com/package/ghagga) (CLI), `ghagga-core`, `ghagga-db` and `ghagga-forge` at 3.9.0, and `ghagga-triage-engine` at 0.3.5.

**LLM providers:** `gateway` (any model via [mcp-llm-bridge](https://github.com/JNZader/mcp-llm-bridge)), `openai-compatible` (any OpenAI-compatible chat API; `groq` is a deprecated alias that keeps the Groq base URL and `GROQ_API_KEY`), `cli-bridge` (local CLIs, including Claude, Codex, Gemini and Copilot), and `ollama`. `ghagga login` saves `gateway`. Older names such as `github`, `anthropic` and `openai` are legacy: stored config is remapped to `gateway`, and passing them explicitly fails.

## Development

```bash
pnpm install
docker compose up postgres redis -d
cp .env.example .env
pnpm --filter ghagga-db db:push
pnpm exec turbo typecheck build test
```

Deep dives live in the [documentation site](https://ghagga.javierzader.com/docs/): [Architecture](https://ghagga.javierzader.com/docs/architecture) · [Memory System](https://ghagga.javierzader.com/docs/memory-system) · [API Reference](https://ghagga.javierzader.com/docs/api-reference) · [Database Schema](https://ghagga.javierzader.com/docs/database-schema)

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues go through [SECURITY.md](SECURITY.md), not public issues.

## Credits

Inspired by [Gentleman Guardian Angel (GGA)](https://github.com/Gentleman-Programming/gentleman-guardian-angel) and [Engram](https://github.com/Gentleman-Programming/engram) by [Gentleman Programming](https://youtube.com/@GentlemanProgramming).

## License

MIT. See [LICENSE](LICENSE).
