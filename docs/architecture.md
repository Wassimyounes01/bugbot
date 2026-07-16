# Bugbot — Architecture

Bugbot reviews unified diffs, not whole repos. A FINDER model traces data flow and error paths across the changed hunks and proposes candidate findings under strict noise rules (no style, no nits — only logic bugs, leaks, races, broken error handling, security, and contract breaks). Every candidate then faces a REFUTER: a second adversarial pass whose default verdict is KILL and which must fail to disprove a finding before it surfaces. Findings arrive as structured JSON — file, line, severity, failure scenario, suggested fix — and the CLI exits nonzero only on confirmed criticals, so it drops straight into CI. Models are one-function adapters; a built-in echo model runs the whole pipeline with no API key.

## Flow

```mermaid
flowchart TD
    D["unified diff\n(stdin / --staged / --diff ref)"] --> F["FINDER\ntrace data flow + error paths"]
    F --> C["candidate findings\n(structured JSON)"]
    C --> R{"REFUTER\ndefault verdict: KILL"}
    R -->|cannot disprove| S["confirmed findings\nfile · line · severity · scenario · fix"]
    R -->|refuted| K["killed\n(logged with kill reason)"]
    S --> E{"any critical?"}
    E -->|yes| X1["exit 1"]
    E -->|no| X0["exit 0"]
    classDef acc fill:#3d1f18,stroke:#E0654C,color:#fff;
    class R acc;
    class S acc;
```

## How it fits together

Bugbot is a two-stage agentic pipeline over a single injectable model function. `reviewDiff(diff, opts)` builds a finder prompt from the capped diff (512KB guard), optional surrounding context, optional known-failure-mode rules, and a hard noise contract, then asks the model for AT MOST N findings as a JSON array. Parsing is defensive by design: code fences are stripped, a balanced-brace scanner extracts the first valid JSON payload from up to eight plausible start points, and one self-correcting retry fires if the reply is unparseable. Candidates are normalized (severity coerced to critical/major/minor, line coerced to a positive integer) and filtered for actionability (file + summary + failure scenario required). Each survivor then faces the refuter sequentially — one model channel at a time — with a prompt that presumes the finding false and demands concrete code reasoning to confirm. Kills are kept with their reasons; confirms surface. `reviewFiles(root, files)` shells `git diff` (falling back to --cached) scoped to the file list and feeds the same pipeline. The model layer (`lib/model.cjs`) resolves a BUGBOT_MODEL adapter exporting `async call(system, prompt)` or falls back to a built-in deterministic echo model, so the entire pipeline — prompts, parsing, refutation, logging, exit codes — runs with no API key. Every run appends a structured record to ./data/findings.jsonl, and nothing in the pipeline throws to the caller.

## Extending it

Every capability is a self-contained module. To add your own, follow the contract the existing
modules use and wire it into the entry point. Keep it portable — config via `.env`, no hardcoded
paths, no personal accounts.

## Design principles

1. **Diff-scoped, always.** Review the changed hunks plus provided context — never invent findings outside the diff.
2. **Noise is banned by contract.** Style, formatting, naming, and taste are excluded in the prompt itself; only demonstrable defect classes surface.
3. **Guilty until proven — for findings.** The refuter's default verdict is KILL; a finding must survive concrete refutation to reach you.
4. **Fail-soft, CI-native.** Model outages and malformed JSON degrade to an empty review; exit 1 fires only on a confirmed critical.
