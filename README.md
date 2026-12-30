<!-- Bugbot — white-label. No personal or company identifiers in this file by design. -->

<p align="center">
  <img src="assets/hero.svg" alt="Bugbot" width="100%">
</p>

<h1 align="center">🐛 Bugbot</h1>

Give a code change a second review before sending a list of concerns to a teammate. One pass proposes issues and a second checks whether the changed lines support each claim.

## Which review comments are worth sending?

The offline demo changes how a program handles missing records. A scripted reviewer proposes two concerns. The second pass dismisses one and keeps the case where an empty lookup leads to the wrong error. The report includes a scenario and a suggested correction.

- **Prepare a pull request** — Read the surviving scenarios before asking for review. Turn each reproducible case into a focused regression test.
- **Check review quality** — Compare the dismissed concerns with the reasons given. A disputed dismissal is a useful place to ask a human reviewer for a closer look.

> [!TIP]
> Run `node examples/demo.cjs` to see one retained finding and one dismissal. Read [the scripted answers](examples/_demo-model.cjs) alongside the sample change.

The demo uses predetermined responses. Real reviews require a configured model, and a human should verify both retained and dismissed findings.

## Turn a boundary mistake into a useful review comment

A chat review of a changed comparison can warn vaguely about edge cases. The developer still needs an input that shows whether the change actually breaks the stated rule.

**Worked example** — Give the reviewer a diff changing `count <= 8` to `count < 8` and explain that a table seats up to eight guests. Ask the finder to identify the file and the rejected party of eight. Have the second pass check the exact changed line against that rule. A confirmed finding should appear with the failure scenario. Try parties of seven, eight and nine in the real code.

**What you gain** — The developer receives a reproducible case and two neighboring inputs for a focused test. Inspect dismissed findings for mistakes too.

**When to keep it simple** — For one comparison, a direct test may be quicker. An empty review is no guarantee that every bug was caught.

[Compare related tools](../../../genesis-suite/blob/codex/initial-release/TOOLS.md) · [Test against your current workflow](../../../genesis-suite/blob/codex/initial-release/WORKFLOWS.md)

<details>
<summary><strong>Technical overview</strong></summary>

<p align="center">
  <b>Two-stage code review for diffs — a finder proposes bugs, an adversarial refuter kills the false positives, and only survivors reach you.</b><br>
  <sub>Bugbot reviews unified diffs, not whole repos. A FINDER model traces data flow and error paths across the changed hunks and proposes candidate findings under strict noise rules (no style, no nits — only logic bugs, leaks, races, broken error handling, security, and contract breaks). Every candidate then faces a REFUTER: a second adversarial pass whose default verdict is KILL and which must fail to disprove a finding before it surfaces. Findings arrive as structured JSON — file, line, severity, failure scenario, suggested fix — and the CLI exits nonzero only on confirmed criticals, so it drops straight into CI. Models are one-function adapters; a built-in echo model runs the whole pipeline with no API key.</sub>
</p>

</details>

<p align="center">
<img src="https://img.shields.io/badge/license-MIT-E0654C" alt="MIT">
<img src="https://img.shields.io/badge/node-%3E%3D18-E0654C" alt="node >= 18">
<img src="https://img.shields.io/badge/self--hosted-%240%20to%20run-E0654C" alt="$0 to run">
</p>

<p align="center">
<code>code-review</code> · <code>diff-scoped</code> · <code>adversarial</code> · <code>false-positive-killer</code> · <code>ci-gate</code> · <code>zero-deps</code>
</p>

---

## Why Bugbot

Most LLM code review fails in one of two ways: it floods you with style nits, or it hallucinates bugs that a guard three lines up already prevents. Bugbot attacks both. Noise rules are baked into every prompt — style, formatting, naming, and taste are explicitly banned; only demonstrable defect classes are allowed. And no finding reaches you on the finder's word alone: an adversarial refuter re-examines each candidate against the same diff and context, assuming it is a false positive, hunting for the guard, the early return, the type narrowing, or the unreachable path that invalidates it. Its default verdict is kill. What survives is short, concrete, and worth your time — each finding names the file and line, the failure scenario with concrete inputs, and a minimal fix. Pipe any diff in, wire any model through a one-function adapter, and gate CI on the exit code.

---

## What it does

| Module | What it does | Signal |
|---|---|---|
| **finder** | Traces data flow + error paths across changed hunks; proposes structured candidate findings under hard noise rules | bug classes only, never style |
| **refuter** | Adversarial second pass per candidate — default verdict KILL; must fail to disprove a finding before it surfaces | false-positive firewall |
| **normalizer** | Defensive JSON extraction (balanced-brace scan, fence stripping, one retry), severity/line coercion, actionability filter | malformed output never crashes a review |
| **CLI + log** | stdin / --staged / --diff &lt;ref&gt; / --files a,b; exit 1 only on confirmed criticals; every run appends to data/findings.jsonl | drops straight into CI |

---

## Architecture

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

---

## Quickstart

```bash
# 1. review your working-tree changes ($0 out of the box — built-in echo model)
git diff | node lib/bugbot.cjs

# 2. review what's staged (pre-commit style)
node lib/bugbot.cjs --staged

# 3. review the last commit, or specific files
node lib/bugbot.cjs --diff HEAD~1
node lib/bugbot.cjs --files src/router.js,src/auth.js

# 4. watch the full find → refute → survive pipeline on a canned buggy diff
node examples/demo.cjs

# 5. wire a real model (one function) and gate CI on the exit code
BUGBOT_MODEL=./examples/model-adapter.cjs git diff origin/main | node lib/bugbot.cjs
```

> Out of the box Bugbot uses a deterministic built-in echo model that returns a clean review — so the pipeline, parsing, and CI gate all run with no API key. Point BUGBOT_MODEL at a module exporting async call(system, prompt) to review with a real model. Every run appends a JSONL record (files, candidates, confirmed, killed, timings) to ./data/findings.jsonl.

---

## See it run

<p align="center">
  <img src="assets/product.svg" alt="Bugbot — product shot" width="100%">
</p>

---

## Repository layout

```
bugbot/
├── lib/
│   ├── bugbot.cjs           ← reviewDiff() + reviewFiles() + the CLI; finder → refuter pipeline
│   └── model.cjs            ← resolves your BUGBOT_MODEL adapter, or the built-in echo model
├── examples/
│   ├── demo.cjs             ← canned buggy diff + scripted model: one finding survives, one gets killed
│   └── model-adapter.cjs    ← a copyable real-model adapter template (async call(system, prompt))
└── data/                    ← findings.jsonl run log (gitignored, auto-created)
```

---

## Concepts

| Concept | Meaning |
|---|---|
| **Finder** | The first model pass: traces data flow and error paths across the changed hunks and proposes structured candidate findings. |
| **Refuter** | The adversarial second pass. It assumes every candidate is a false positive and hunts for the guard, early return, or unreachable path that kills it. Default verdict: kill. |
| **Noise rules** | A prompt-level contract banning style, formatting, naming, and taste — only demonstrable defect classes are allowed to surface. |
| **Candidate vs confirmed** | A candidate is what the finder proposes; confirmed is what survives refutation. Only confirmed findings are shown. |
| **Kill reason** | Every killed candidate is logged with the refuter's concrete reasoning — auditable, never silently dropped. |
| **CI gate** | The CLI exits 1 only when a confirmed critical survives — pipe a diff in and let the exit code decide the build. |
| **Model adapter** | One async function call(system, prompt) wired via BUGBOT_MODEL; the built-in echo model runs the pipeline with no API key. |

---

## Design principles

1. **Diff-scoped, always.** Review the changed hunks plus provided context — never invent findings outside the diff.
2. **Noise is banned by contract.** Style, formatting, naming, and taste are excluded in the prompt itself; only demonstrable defect classes surface.
3. **Guilty until proven — for findings.** The refuter's default verdict is KILL; a finding must survive concrete refutation to reach you.
4. **Fail-soft, CI-native.** Model outages and malformed JSON degrade to an empty review; exit 1 fires only on a confirmed critical.

---

<p align="center"><sub>Bugbot · find · refute · surface survivors · MIT</sub></p>
