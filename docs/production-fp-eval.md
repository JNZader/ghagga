# Production-quality false-positive evaluation

GHAGGA runs a deterministic production-quality evaluation in CI. The suite checks that the built-in migration, resilience, performance, and CI/CD scanners tell safe look-alike diffs apart from real issues. It does not call an LLM and does not need API keys. The existing security false-positive suite is unchanged.

## What it measures

Each corpus case is a unified diff with a ground-truth label:

- **safe** — looks risky, but the change is fine (PostgreSQL 11 constant default, initial schema, down migration, `NOT VALID` check, timeout outside the hunk, query with `LIMIT`).
- **vulnerable** — a real issue used as a recall control (dropped column, non-concurrent index, foreign key without `NOT VALID`, fetch without timeout, unbounded `findMany`, CI gate made non-blocking).

| Metric | Definition | CI threshold |
| ------ | ---------- | ------------ |
| False-positive rate | safe cases that still publish an open production finding | `≤ 0.15` |
| Recall | vulnerable cases that still publish an open production finding | `≥ 0.85` |

## How it runs

```bash
pnpm test:production-fp
pnpm --filter ghagga-core test:production-fp
```

CI runs the suite in the **Security FP Eval** job, after `pnpm test:security-fp`. The job stays required by **CI Gate**.

Production findings do not fail the `ghagga/security` check. That check still keys off security categories and sources only.
