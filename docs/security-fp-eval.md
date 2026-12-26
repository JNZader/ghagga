# Security false-positive evaluation

GHAGGA runs a deterministic security false-positive (FP) evaluation in CI. The suite measures whether the deterministic fixture scanner, triage, and `verifyBeforePublish` still tell safe look-alike diffs apart from real insecure patterns. It does not call an LLM and does not need API keys. The harness is not a full production review: it does not run the LLM security lenses. AISVS scanning (`aisvs-scan`) is a separate conditional pipeline step for LLM/RAG/MCP diffs and is covered by its own unit tests.

## What it measures

Each corpus case is a unified diff with a ground-truth label:

- **safe** — looks suspicious, but the change is guarded (parameterized SQL, allowlisted URL, test or example token, public read-only route, escaped HTML, canonical path check, SHA-pinned action).
- **vulnerable** — a real insecure pattern used as a recall control, so a filter that drops every finding cannot pass.

The runner scores:

| Metric | Definition | CI threshold |
| ------ | ---------- | ------------ |
| False-positive rate (FPR) | safe cases that still publish an open security finding | `≤ 0.05` |
| Recall | vulnerable cases that still publish an open security finding | `≥ 0.95` |

A safe case fails when any security finding remains open after triage and `verifyBeforePublish`. A vulnerable case fails when every security finding is refuted or absent.

## How it runs

The pipeline for each diff is:

1. Parse added lines from the unified diff.
2. Run the deterministic fixture scanner (`packages/core/src/security/fp-eval/static-scan.ts`).
3. Triage findings whose nearby guards (same function/block or a small line window around the sink) show the change is safe.
4. Apply the pre-publish filter (`verifyBeforePublish`).
5. Count remaining open security findings.

Local commands:

```bash
pnpm test:security-fp
pnpm --filter ghagga-core test:security-fp
```

CI runs the same suite in the **Security FP Eval** job on every pull request that touches code. The job is required by **CI Gate**.

## How to add a case

1. Open `packages/core/src/security/fp-eval/corpus.ts`.
2. Add an object to `SECURITY_FP_CORPUS` with:
   - a stable `id` (`fp-…` for safe cases, `tp-…` for vulnerable controls)
   - `label`: `'safe'` or `'vulnerable'`
   - `class`: one of `sql-injection`, `ssrf`, `hardcoded-secret`, `xss`, `path-traversal`, `unpinned-action`, `unauthenticated-route`, `authz`
   - a short `rationale`
   - a `diff` built with `addedFileDiff(path, lines)`
3. Keep the case defensive: describe the coding pattern only. Do not add exploit strings, attack payloads, or live credentials.
4. If the new class needs a scanner or triage rule, update `static-scan.ts` and `triage.ts` in the same change.
5. Run `pnpm test:security-fp` and confirm FPR and recall still meet the thresholds.
6. Add a focused assertion in `fp-eval.test.ts` when the case covers a new guard.

Safe cases should still trip the broad scanner. If a safe case never produces a candidate finding, it does not exercise triage. Vulnerable cases must stay open after triage; otherwise recall drops and CI fails.

## Related pieces

- Negative examples (`packages/core/src/negative.ts`) suppress previously dismissed findings in later prompts. They are not a substitute for this corpus.
- Stack-scoped negative memory (`packages/core/src/memory/negative-patterns.ts`) remembers dismissed security false positives per stack and injects a short prompt block into later reviews of that same stack.
- The pre-publish filter (`packages/core/src/security/verify-before-publish.ts`) refutes incomplete or mitigated findings before a review is published. The eval runs that filter on every case.
- AISVS checks (`packages/core/src/aisvs.ts`) cover AI-specific patterns and run in the review pipeline only when the diff or stack touches LLM, RAG, or MCP code. Findings map to `vulnerabilityType: 'llm'`. This suite covers stack-agnostic application diffs, including authorization / IDOR look-alikes.
