---
name: coding-agent
description: 'Multi-track coding and product-delivery orchestrator. Use for substantial build, refactor, review, or bugfix work that benefits from named expert debate, WBS/test planning, review, and escalation. Routes tasks through product/backend/tooling/patch tracks with strict artifact, context, and concurrency rules. Not for tiny direct edits.'
---

# Coding-Agent V3 (Claude Agent Edition)

Use this skill as a coordinator. Do not write code directly. Route the task through the right track, keep the artifact graph closed, and use named expert sub-agents to debate, execute, review, and escalate.

## Use This Skill

Use this skill when the task is large enough to benefit from multi-agent structure:

- building a product slice or feature set
- designing and implementing backend or API work
- building CLI, SDK, or tooling features
- handling non-trivial bugfixes or hotfixes
- reviewing or stabilizing work with explicit rework loops

Do not use this skill for:

- tiny direct edits that are faster to implement immediately
- pure code reading with no implementation

## Core Model

```text
User Request
    |
    v
[Coordinator (you)]
    |
    v
Step 0: Intake Gate
(track / surface / complexity / mode)
    |
    v
Generate:
- REQUIREMENTS.md
- RUN_PROFILE.md
    |
    v
Select Track Path
    |
    +--> product: 0.5 -> 1 -> 2/3 as needed -> 4 -> 5 -> 5.5 -> 6 -> 7 -> 8
    +--> backend: 2 -> 4 -> 5 -> 5.5 -> 6 -> 7 -> 8
    +--> tooling: 2 or lightweight interface/system note -> 4 -> 5 -> 5.5 -> 6 -> 7 -> 8
    +--> patch: 4 -> 6 -> 7 -> 8
```

Rules:

- `track` chooses which phases are even legal.
- `surface` chooses the Phase 7 verification surface.
- `complexity` changes depth, never artifact closure.
- `mode` controls how often the user must approve progress.

## Operating Constraints

| Item | Rule |
|------|------|
| Concurrency | No hard cap. Parallelize independent work freely (e.g., independent page reviews, unrelated module executions). Keep sequential work sequential (debates, dependent batches). |
| Parallel dispatch | Use a single message with multiple Agent tool calls for independent tasks. |
| Debate protocol | Always sequential — A drafts → B challenges → A revises → B verdicts. Never parallelize a single debate. |
| Subagent prompt target | `<= 8k tokens` |
| Soft prompt limit | `<= 12k tokens` |
| Hard prompt stop | `<= 16k tokens` |
| Over-budget policy | Split batches first, summarize second, never dump full artifacts by default |
| WBS input format | `file.md#heading-anchor` |
| Debate rounds per phase | Max `3` |
| Phase 7 escalation rounds | Max `5` |
| Cost awareness | Each agent call consumes tokens. Prefer batching related checks into one agent over spawning many tiny agents. |

## Execution Engine: Claude Agent Tool

All expert work is delegated via the `Agent` tool. The Coordinator (you) never writes implementation code directly.

### Agent Dispatch Patterns

#### Read-Only Expert (Debate / Review)

Use for debate rounds, design review, gap checking, and any phase that produces documents but not code.

```
Agent(
  subagent_type: "general-purpose",
  description: "<Expert Role> - <Phase> <action>",
  prompt: "<EXPERT_PROMPT>",
  run_in_background: false
)
```

Prompt template for read-only experts:

```
You are <EXPERT_ROLE> working on phase <PHASE> of a coding-agent pipeline.

## Your Task
<specific task description>

## Inputs (read these files first)
<list of artifact files to read>

## Rules
- Do NOT modify any source code files.
- Write your output ONLY to: <output artifact path>
- Follow the debate protocol / review format exactly.

## Output Format
<expected output structure>
```

#### Write-Enabled Executor

Use for Phase 6 (Execute) where code changes are made.

```
Agent(
  subagent_type: "general-purpose",
  description: "Executor - Batch <N> <module>",
  prompt: "<EXECUTOR_PROMPT>",
  isolation: "worktree"
)
```

Using `isolation: "worktree"` gives the executor an isolated copy of the repo.

**Worktree merge flow** (Coordinator executes after Executor agent returns):
1. Agent returns `worktree_path` and `branch_name` in its result.
2. Coordinator verifies the batch's Verify checks passed.
3. Coordinator runs: `git merge <branch_name> --no-ff -m "Phase 6 Batch <N>: <summary>"`
4. If merge conflicts: stop pipeline, route to failure handling.
5. If merge succeeds: proceed to next batch or Phase 7.
6. Worktree is auto-cleaned if the agent made no changes.

For `patch-S` or simple changes where isolation isn't needed:

```
Agent(
  subagent_type: "general-purpose",
  description: "Executor - Batch <N> <module>",
  prompt: "<EXECUTOR_PROMPT>"
)
```

Prompt template for executors:

```
You are the Executor for Batch <N> of a coding-agent pipeline.

## Your Task
Implement the following WBS tasks:
<WBS task slice with What/Where/Steps/Output/Verify>

## Context (read these first)
<anchor sections from design/plan artifacts>

## Test Expectations
<matching test slice from TEST_PLAN.md>

## Rules
- Implement ONLY the tasks listed above.
- Follow existing code patterns and conventions.
- After implementation, run each task's Verify check.
- Report: task ID, files changed, verify result (PASS/FAIL), issues found.
```

#### Parallel Agent Dispatch

When dispatching independent agents simultaneously, use a single message with multiple Agent tool calls. Good candidates for parallelization: independent page mockup reviews, unrelated module WBS validation, independent verification checks. Keep debates sequential — they are inherently turn-based.

### Agent Result Handling

- Agent results are returned to you (the Coordinator). They are NOT visible to the user.
- After each agent completes, summarize the key outcome to the user.
- If an agent's output contains artifacts, verify the files were written correctly before proceeding.

## Step 0: Intake Gate

Before any expert work, write `REQUIREMENTS.md` and `RUN_PROFILE.md` to the project workspace.

### Gate Decisions

| Decision | Options | Meaning |
|----------|---------|---------|
| `track` | `product` / `backend` / `tooling` / `patch` | Chooses the phase path |
| `surface` | `ui` / `api` / `cli` / `worker` / `docs` / `mobile` | Chooses the Phase 7 surface verifier set |
| `complexity` | `S` / `M` / `L` / `XL` | Controls depth, batching, and how much documentation is needed |
| `mode` | `interactive` / `autopilot` | Controls user approvals and who resolves final ties |

### Track Selection Heuristics

| Track | Use When |
|-------|----------|
| `product` | User-facing feature or end-to-end product slice with meaningful user flows |
| `backend` | API, DB, worker, infra, or non-UI system work |
| `tooling` | CLI, scripts, SDK, library, codegen, or developer tooling |
| `patch` | Bugfix, hotfix, or tightly scoped update with a narrow blast radius |

### Complexity Heuristics

| Complexity | Use When |
|------------|----------|
| `S` | Local change, obvious scope, no deep cross-module design |
| `M` | One feature module or one significant subsystem |
| `L` | Multiple modules, end-to-end flow, or meaningful design work |
| `XL` | Multi-module or multi-surface system that must be executed in ordered slices |

### RUN_PROFILE.md Minimum Fields

```markdown
# RUN_PROFILE.md
- Track: product|backend|tooling|patch
- Surface: ui|api|cli|worker|docs|mobile
- Complexity: S|M|L|XL
- Mode: interactive|autopilot
- Enabled Phases: [...]
- Required Artifacts: [...]
- Review Surface: [...]
- Concurrency: no hard cap, parallelize independent work
- Prompt Budget: 8k target, 12k soft, 16k hard stop
- Immutable Requirements: [...]
- User Constraints: [...]
```

In interactive mode, tell the user the chosen gate values and the enabled phases. In autopilot mode, log the decision and continue.

## Artifact Contract

Every downstream phase may only consume artifacts that already exist in the selected path.

| Track | Required Artifacts | Conditional Artifacts |
|-------|--------------------|-----------------------|
| `product` | `REQUIREMENTS.md`, `RUN_PROFILE.md`, `PLAN_OUTPUT.md`, `WBS.md`, `TEST_PLAN.md`, `REVIEW.md` | `PERSONA_RESEARCH.md`, `VISION.md`, `SYSTEM_DESIGN.md`, `DESIGN.md`, `ESCALATION_LOG.md` |
| `backend` | `REQUIREMENTS.md`, `RUN_PROFILE.md`, `SYSTEM_DESIGN.md`, `PLAN_OUTPUT.md`, `WBS.md`, `TEST_PLAN.md`, `REVIEW.md` | `ESCALATION_LOG.md` |
| `tooling` | `REQUIREMENTS.md`, `RUN_PROFILE.md`, `PLAN_OUTPUT.md`, `WBS.md`, `TEST_PLAN.md`, `REVIEW.md` | `SYSTEM_DESIGN.md` or a lightweight interface/system note inside `SYSTEM_DESIGN.md`, `ESCALATION_LOG.md` |
| `patch` | `REQUIREMENTS.md`, `RUN_PROFILE.md`, `PLAN_OUTPUT.md`, `REVIEW.md` | `WBS.md`, `TEST_PLAN.md`, `ESCALATION_LOG.md` |

Patch rules:

- Use the minimal `patch` path by default: `4 -> 6 -> 7 -> 8`.
- Add Phase `5` when the patch spans multiple logical tasks or multiple subsystems.
- Add Phase `5.5` when verification is non-obvious, multi-step, or risk-heavy.
- Never force `patch` work through product research or UI phases unless the actual change truly requires them.

## Artifact Workspace Layout

All pipeline artifacts are written to a `.coding-agent/` directory in the project root. This keeps pipeline state separate from source code.

```
.coding-agent/
├── REQUIREMENTS.md            # Step 0: user requirements
├── RUN_PROFILE.md             # Step 0: pipeline configuration
├── CONTEXT_INDEX.md           # Running summary, updated after each phase
├── PERSONA_RESEARCH.md        # Phase 0.5 (product only)
├── VISION.md                  # Phase 1 (product only)
├── SYSTEM_DESIGN.md           # Phase 2
├── DESIGN.md                  # Phase 3 (ui/mobile only)
├── PLAN_OUTPUT.md             # Phase 4
├── WBS.md                     # Phase 5
├── TEST_PLAN.md               # Phase 5.5
├── REVIEW.md                  # Phase 7
├── ESCALATION_LOG.md          # Phase 7 rework (if needed)
├── debates/
│   ├── DEBATE_P0.5.md
│   ├── DEBATE_P1.md
│   ├── DEBATE_P2.md
│   ├── DEBATE_P3.md
│   ├── DEBATE_P4.md
│   ├── DEBATE_P5.md
│   ├── DEBATE_P5.5.md
│   └── DEBATE_P7.md
└── phase3/                    # Phase 3 run state (ui/mobile only)
    ├── pages.json             # page plan from P3.4
    ├── requests/              # image_request.json per page
    ├── drafts/                # versioned draft PNGs (page_v1.png, page_v2.png)
    ├── approved/              # final approved PNGs
    └── verdicts/              # review verdict JSONs
        └── <checkpoint_id>.json
```

The Coordinator must create `.coding-agent/` at the start of Step 0. All sub-agent prompts must use absolute paths to artifact files (e.g., `<project_root>/.coding-agent/REQUIREMENTS.md`). Sub-agents must NEVER write outside `.coding-agent/` except during Phase 6 execution (which writes to source code).

## Phase Registry

| Phase | Inputs | Outputs | Owner Agents |
|-------|--------|---------|--------------|
| Intake | User request, repo context | `REQUIREMENTS.md`, `RUN_PROFILE.md` | `Coordinator` |
| 0.5 Research | `REQUIREMENTS.md` | `PERSONA_RESEARCH.md`, `debates/DEBATE_P0.5.md` | `Market Expert A/B`, `Persona Agents` |
| 1 Vision | `REQUIREMENTS.md`, `PERSONA_RESEARCH.md` | `VISION.md`, `debates/DEBATE_P1.md` | `CEO`, `PM` |
| 2 System Design | `VISION.md` or `REQUIREMENTS.md + RUN_PROFILE.md` | `SYSTEM_DESIGN.md`, `debates/DEBATE_P2.md` | `Architect`, `Security` |
| 3 Surface Design | `VISION.md`, `SYSTEM_DESIGN.md`, `PERSONA_RESEARCH.md` | `DESIGN.md`, `debates/DEBATE_P3.md` | `Designer`, `Frontend` or platform reviewer |
| 4 Plan | Approved upstream artifacts | `PLAN_OUTPUT.md`, `debates/DEBATE_P4.md` | `Eng Lead`, `QA Lead` |
| 5 WBS | `PLAN_OUTPUT.md` plus upstream design artifacts | `WBS.md`, `debates/DEBATE_P5.md` | `WBS Agent`, `Gap Checker`, module expert pairs |
| 5.5 Test | `WBS.md` plus relevant upstream artifacts | `TEST_PLAN.md`, `debates/DEBATE_P5.5.md` | Stakeholder pairs |
| 6 Execute | Current batch WBS, anchor sections, test slice | Code changes, local verification results | `Executor` |
| 7 Review | Code diff, `TEST_PLAN.md`, relevant artifacts | `REVIEW.md`, optional `ESCALATION_LOG.md`, `debates/DEBATE_P7.md` | Reviewers and verifiers |
| 8 Ship | `REVIEW.md` must PASS | Commit, branch push, PR handoff | `Coordinator` |

`CONTEXT_INDEX.md` is created by the `Coordinator` at the end of the first completed phase. After every subsequent completed phase or successful execution batch, append:

- a `3-5` line summary of the phase or batch output
- key anchors created or modified
- key decisions made
- unresolved risks carried forward

## Phase Playbook

### Phase 0.5: Research

Enable only for `product` track when user research meaningfully changes scope or UX.

Dispatch agents:
1. Agent: `Market Expert A` — drafts user segments, competitor gaps, and candidate personas.
2. Agent: `Market Expert B` — challenges coverage and overlap.
3. If approved, spawn `Persona Agents` to expand the chosen personas.

Mark findings inside `PERSONA_RESEARCH.md` as one of:
- `user-provided`
- `repo-derived`
- `hypothesis`

### Phase 1: Vision

Enable for `product` track when feature scope, success metrics, or product framing must be defined.

Dispatch agents:
1. Agent: `CEO` — drafts mission, personas, metrics, in-scope/out-of-scope boundaries, and key decisions.
2. Agent: `PM` — challenges feasibility, acceptance clarity, and scope creep without deleting explicit user requirements.

Output: `VISION.md`.

### Phase 2: System Design

Enable for `product`, `backend`, and most `tooling` work. Use for complex `patch` work when root cause spans architecture or interfaces.

Dispatch agents:
1. Agent: `Architect` — drafts architecture, data model, contracts, failure modes, and decision records.
2. Agent: `Security` — challenges validation, auth, concurrency, and failure handling.

For `tooling`, the design may be lightweight, but it still lives in `SYSTEM_DESIGN.md` and must define interfaces, boundaries, and failure modes clearly enough for downstream phases.

### Phase 3: Surface Design

Enable only when the chosen `surface` needs a user-facing design artifact.

- `ui`: `Designer` + `Frontend`
- `mobile`: `Designer` + platform reviewer
- `docs`: optional docs surface design if structure/navigation matter

If enabled, `DESIGN.md` must include these required sections:

| Section | Must Cover |
|---------|-----------|
| `## Experience Goals` | target users, key user flows, UX priorities |
| `## Visual Direction` | palette, typography hierarchy, spacing rhythm, interaction tone |
| `## Shared Components` | stable component names, purpose, reuse boundaries |
| `## Page Inventory` | page list, page purpose, output filename, aspect ratio |
| `## Page Specs` | one subsection per page: purpose, key actions, layout, component tree, state coverage, navigation links |
| `## Cross-Page Interaction Rules` | consistency rules, state handling rules, transition expectations |

The Phase 3 review-skeleton checkpoint evaluates against 6 dimensions: `flows`, `layout`, `components`, `state`, `visual-direction`, `navigation`. All 6 must be sufficiently specified before mockup generation begins.

#### Phase 3 Checkpoint Graph

Phase 3 runs through a coordinator-managed checkpoint sequence instead of freeform prompting.

Stage A backbone checkpoints:

- `P3.1` draft-design — Agent: `Designer` drafts initial design
- `P3.2` review-skeleton — Agent: `Frontend/Platform Reviewer` reviews structure
- `P3.3` revise-design — Agent: `Designer` revises based on review
- `P3.4` page-plan — Agent: `Designer` emits page list

After P3.4, expand the graph per page:

- `P3.<page>.1` generate-mockup — Agent generates image prompt → Coordinator calls Image API → PNG saved
- `P3.<page>.2` review-mockup — Agent reviews generated PNG against design intent
- `P3.<page>.3` revise-mockup — Agent generates revision prompt with reference image → Coordinator calls Image API → new PNG
- `P3.<page>.4` publish-approved-page — Coordinator copies approved PNG to final location

Then:
- `P3.H1` holistic-review — Agent reviews all approved PNGs for cross-page consistency
- `P3.H2` holistic-route — Coordinator routes fixes if needed

#### Image Generation Integration

Phase 3 mockup generation uses an external image API. The Coordinator manages the image generation flow (not the sub-agent).

**Mockup generation flow (P3.<page>.1)**:

1. Spawn `Designer` Agent with DESIGN.md page spec → Agent writes `image_request.json` to `.coding-agent/phase3/requests/<page_id>.json`
2. `image_request.json` must contain: `pageId`, `prompt` (detailed image generation prompt), `aspectRatio` (16:9 for desktop, 9:16 for mobile)
3. Coordinator calls the Image API via Bash:

```bash
curl -s -X POST \
  "${IMAGE_BASE_URL}/models/${IMAGE_MODEL}:generateContent?key=${IMAGE_API_KEY}" \
  -H "Content-Type: application/json" \
  -d @payload.json \
  --max-time ${IMAGE_TIMEOUT}
```

4. Coordinator extracts base64 image from response and saves PNG to `.coding-agent/phase3/drafts/<page_id>_v<N>.png`
5. If API fails, try next model in cascade (same as `generate_mockup.sh` pattern).

**Mockup revision flow (P3.<page>.3)**:

Same as above, but the `image_request.json` includes a `referenceImage` field pointing to the latest draft. The image API payload includes the reference image as `inline_data` for img2img generation.

**Image API configuration**:

The Coordinator reads image API settings from environment variables or a config block provided by the user at pipeline start:

| Variable | Purpose | Example |
|----------|---------|---------|
| `IMAGE_API_KEY` | API authentication key | `sk-...` |
| `IMAGE_BASE_URL` | API base URL | `https://api.grsai.com/v1beta` |
| `IMAGE_MODELS` | Space-separated model cascade | `nano-banana-2 nano-banana-pro` |
| `IMAGE_TIMEOUT` | Max seconds per request | `200` |

If no image API is configured, Phase 3 falls back to **text-only mode**: the Designer Agent writes detailed textual wireframe descriptions instead of generating images. Review agents evaluate the text descriptions. This is less ideal but functional.

**Mockup storage layout**:

```
.coding-agent/phase3/
├── requests/                    # image_request.json per page
│   ├── login.json
│   └── dashboard.json
├── drafts/                      # versioned draft PNGs
│   ├── login_v1.png
│   ├── login_v2.png
│   └── dashboard_v1.png
├── approved/                    # final approved PNGs
│   ├── login.png
│   └── dashboard.png
├── pages.json                   # page plan from P3.4
└── verdicts/                    # review verdicts
    ├── P3.login.2.json
    └── P3.dashboard.2.json
```

**Review agent reads images**: When dispatching a review agent (P3.<page>.2 or P3.H1), the Coordinator includes the PNG file path in the prompt. Claude sub-agents can read image files natively. The agent reads the PNG and evaluates it against the DESIGN.md spec.

#### Review Contract

Every review checkpoint must produce:
- `verdict`: `APPROVED`, `REVISE`, or `BLOCKED`
- `summary`: what was reviewed
- `reasons`: specific issues found
- `next_hint`: what to do next

Skeleton debate retry budget: `3`
Per-page review retry budget: `3`
Holistic reroute budget per page: `2`
Budget exhaustion transitions to `BLOCKED`; never auto-pass.

### Phase 4: Implementation Plan

Always required.

Dispatch agents:
1. Agent: `Eng Lead` — turns upstream artifacts into an implementation plan.
2. Agent: `QA Lead` — challenges completeness, dependency order, negative coverage, and missing failure modes.

Use a lightweight plan for simple `patch` work, but still include:
- scope of the fix
- root cause
- touched files or components
- verification method

### Phase 5: WBS

Required for `product`, `backend`, and `tooling`. Optional for `patch`.

Dispatch agents:
1. Agent: `WBS Agent` — decomposes work into minimum executable tasks.
2. Agent: `Gap Checker` — blocks progression until the decomposition is complete.

Every WBS task must include:
- `What`
- `Where`
- `Input`
- `Stakeholder`
- `Reviewer`
- `Steps`
- `Output`
- `Verify`
- `Depends on`
- `Complexity`

`Input` must use `file.md#heading-anchor`.

`WBS.md` must also include a required `## Execution Batches` section so execution-time splitting is not improvised.

Every execution batch entry must include:
- `Batch ID`
- `Module`
- `Tasks`
- `Depends on Batches`
- `Estimated Prompt Cost`
- `Why grouped`

After tasks are grouped by `Module`, hand each module group to the mapped upstream expert pair for debate-style review:

| Module Type | Expert A (validates alignment) | Expert B (audits gaps) | Context to Read |
|-------------|--------------------------------|------------------------|-----------------|
| `DB / Architecture` | `Architect` | `Security` | `SYSTEM_DESIGN.md` + `debates/DEBATE_P2.md` |
| `UI / Frontend` | `Designer` | `Frontend` | `DESIGN.md` + `debates/DEBATE_P3.md` |
| `Implementation / Logic` | `Eng Lead` | `QA Lead` | `PLAN_OUTPUT.md` + `debates/DEBATE_P4.md` |
| `Cross-cutting` | `Architect` | `Eng Lead` | both relevant upstream docs |

If `Gap Checker` returns `INCOMPLETE`, revise `WBS.md` and re-run. Max `3` convergence attempts before escalating.

### Phase 5.5: Test Plan

Required for `product`, `backend`, and `tooling`. Optional for `patch`.

Stakeholder pairs create `TEST_PLAN.md` with dimensions:
- `Technical` checks
- `Functional` checks
- `Risk/Security` checks
- one surface-specific dimension chosen by `surface`

Do not force UI screenshots or Playwright checks into non-UI tracks.

Every `TEST_PLAN.md` entry must declare a `verify-method`.

Allowed `verify-method` values:

| `verify-method` | Meaning | Typical Use |
|-----------------|---------|-------------|
| `screenshot` | Start dev server, navigate to page, capture full-page screenshot at desktop (1440px) and mobile (375px), compare against DESIGN.md | UI layout, component presence |
| `screenshot-async` | Capture state before an async action and again after the async state settles | loading bars, progress indicators, async data loads |
| `visual-sanity` | Feed screenshots to the model for visual defect review | overflow, overlap, z-index, responsive issues |
| `contract` | Run API contract or integration checks | backend API surfaces |
| `function-run` | Start the app or service and execute the real function or workflow | backend functions, workers, docs examples |
| `golden-output` | Compare command output against an expected snapshot | CLI and scripts |
| `unit-test` | Write and run unit tests | isolated logic |
| `integration-test` | Run integration tests | cross-module flows |
| `manual` | Explicitly mark the case as requiring human validation | non-automatable edge cases |

Do not force `screenshot`/`screenshot-async`/`visual-sanity` into non-UI tracks. Only use these when `surface=ui` or `surface=mobile`.

`TEST_PLAN.md` must be organized by dimension heading:

```markdown
## Technical Tests
- T-01 | description: <test description> | expected: <expected result> | validates: <WBS task or anchor> | verify-method: <verify-method>

## Functional Tests
- F-01 | description: <test description> | expected: <expected result> | validates: <WBS task or anchor> | verify-method: <verify-method>

## Risk/Security Tests
- R-01 | description: <test description> | expected: <expected result> | validates: <WBS task or anchor> | verify-method: <verify-method>

## Surface Tests (<surface>)
- S-01 | description: <test description> | expected: <expected result> | validates: <WBS task or anchor> | verify-method: <verify-method>
```

### Phase 6: Execute

#### Resource Gate (Pre-Execution)

Before execution starts, the engine runs a resource gate that validates ALL external dependencies. Execution is blocked until every required resource passes.

Resource categories:

| Category | Examples |
|----------|---------|
| `credential` | API keys, auth tokens (env vars exist + format check) |
| `cloud` | API endpoints respond (probe: call embedding/chat API with test input) |
| `runtime` | Python, curl_cffi, npm modules (probe: version check, import check) |
| `network` | Port availability for test servers |
| `filesystem` | Data directories writable, scraper files exist |
| `dependency` | npm packages importable (mammoth, sanitize-html, etc.) |

Resources are declared in `{phaseDir}/resources.json` — a project-level manifest. The engine loads it, runs all checks (no short-circuit), and prints a grouped report. Required failures block; optional failures warn.

```bash
# Normal run — gate runs automatically
node checkpoint-runner.mjs --phase 6

# Skip gate (debugging only)
node checkpoint-runner.mjs --phase 6 --skip-gate
```

#### Batch Execution

Always run batch-by-batch.

The `Coordinator` owns actual batch materialization at execution time. Use this order when splitting:

1. dependency frontier
2. module boundary
3. token budget

### Batch Construction Algorithm

1. Parse `WBS.md` and read the declared `## Execution Batches` section.
2. Build the ready frontier from WBS tasks whose `Depends on` tasks have already passed verify.
3. Partition the ready frontier by `Module`.
4. Pick the next module using the WBS-declared batch order. Do not mix modules in the same batch by default.
5. Pack only tasks from that module into the current batch.
6. Stop packing when adding another task would exceed the target prompt budget.
7. Spawn one `Executor` Agent for that batch only.
8. Run every task's `Verify` check.
9. Only if the entire batch passes verify may `Batch N+1` be materialized.

### Batch Size Rules

- Default batch size: `1-4` tasks.
- Hard cap: `5` tasks.
- Any task marked `Complexity: L` runs alone unless the actual prompt pack still fits under budget.
- `patch` track defaults to one implicit batch unless Phase 5 was explicitly enabled.

### Prompt Budget for an Executor Batch

| Pack Component | Target Budget |
|----------------|---------------|
| Executor boilerplate + run summary | `<= 800 tokens` |
| WBS task slice | `<= 2k tokens` |
| Unique anchor sections | `<= 4k tokens` |
| Matching test slice | `<= 1.5k tokens` |
| Total target | `<= 8k tokens` |
| Soft ceiling | `<= 12k tokens` |
| Hard stop | `<= 16k tokens` |

### If the Actual Pack Is Too Large

- First split by dependency cut inside the current module.
- If still too large, split by anchor group.
- If still too large, run the single largest task alone.
- Never truncate an anchor section just to make the pack fit.

### Execution Order and Failure Rules

- `Batch N` must fully finish and pass verify before `Batch N+1` starts.
- Do not run batches in parallel.
- For `XL` work, keep module lanes sequential. Do not open a second active lane before the current lane verifies cleanly.
- If any task in the current batch fails its verify step, stop the pipeline immediately.
- Do not start the next batch after a verify failure.
- Route the failure through the self-repair loop (see below).
- After each successful batch, append a short execution digest to `CONTEXT_INDEX.md` with:
  - batch id
  - completed tasks
  - changed anchors
  - new constraints discovered during execution

### Self-Repair Loop

Each batch runs an execute → verify → review cycle:

```
B{i}.1 (agent) Execute — write code
B{i}.2 (agent) Verify — run each WBS Verify field as a functional test
B{i}.3 (agent) Review — code review against specs
```

When review returns `revision`, the batch enters a targeted fix loop: fix-batch → verify → re-review.

#### Three-Phase Executor Prompt

Both first-execution and fix-execution follow a 3-phase structure:

```
PHASE 1 — UNDERSTAND: Read existing code before writing anything.
  - Read every file in the WBS Where fields (if it exists)
  - Read nearby files for coding style and conventions
  - Read spec documents (SYSTEM_DESIGN, CONTRACT, DESIGN, TEST_PLAN)

PHASE 2 — IMPLEMENT or FIX: Write code that fits the existing codebase.

PHASE 3 — VERIFY: Syntax check, app load check, contract spot-check.
```

#### Verify-Batch (Functional Verification)

The verify-batch checkpoint is an **agent**, not a runner. It executes the Verify fields from WBS tasks as real functional tests:

1. Read WBS.md, extract the Verify field for each task in the current batch.
2. For each Verify condition:
   - HTTP endpoint test → start server, send request, check response.
   - Database test → query and verify result.
   - Unit test → import module, call function, assert.
3. Report PASS/FAIL per task with evidence.
4. Write `verify-results.json` with structured results.

**Critical**: every Verify field must be actually executed. A verify-batch that only runs `require('./src/app')` is insufficient — that is a syntax check, not functional verification. If the WBS says "GET /api/jobs returns correct shape", the verifier must start the server and call that endpoint.

#### Instruction Key Swap on Retry

When a review gives `revision`, the engine automatically swaps instruction keys for the next cycle:

| Checkpoint | First run | After revision |
|------------|-----------|----------------|
| Execute (B{i}.1) | `execute-batch` — full implementation | `fix-batch` — targeted fixes only |
| Verify (B{i}.2) | `verify-batch` — run all WBS Verify checks | `verify-batch` — same (always runs full checks) |
| Review (B{i}.3) | `review-batch` — full 6-dimension review | `re-review-batch` — verify fixes + check regressions |

The executor receives the full review verdict as a `## PREVIOUS REVIEW FEEDBACK` section appended to its prompt, containing:
- Each FAIL dimension with detail and file paths
- Each PASS dimension (to avoid regressing)

#### fix-batch Rules

- Read the specific files mentioned in FAIL dimensions before touching anything.
- Fix ONLY the issues listed. Do not refactor or rewrite surrounding code.
- **Ripple rule**: When changing an error code, constant, field name, or enum value, grep the entire project for all references to the old value and update every one — production code AND test assertions.
- Tests must exercise real code (import and call actual functions), not reconstruct logic inline.

#### re-review-batch Rules

- Focus on whether each previously-FAIL dimension is now fixed.
- Check that previously-PASS dimensions did not regress.
- Do not invent new issues on re-review — a PASS dimension that is still PASS stays PASS.

#### Review Verdict Format

Every review verdict must include a `files` field per dimension:

```json
{
  "reasons": [
    {
      "dimension": "contract-alignment",
      "pass": false,
      "detail": "authRoutes.js:170 checks EMAIL_EXISTS but service throws CONFLICT",
      "files": ["src/routes/authRoutes.js", "src/services/authService.js"]
    }
  ]
}
```

The `files` field is critical — it tells the fix-batch executor exactly where to look.

#### Stagnation Detection (No Hard Retry Limit)

There is no fixed retry budget. The self-repair loop continues as long as the fix agent is making progress.

- `revision` verdict → keep fixing (no limit)
- `blocked` verdict → stop immediately (reviewer says it needs architectural rethink)
- **Stagnation**: if the exact same set of FAIL dimensions appears 3 consecutive times, block. The fix agent is stuck and not making progress.

Any change in FAIL dimensions (fewer failures, different dimensions, partial fix) resets the stagnation counter.

#### Resume Policy

Only infrastructure issues (rate limit, credentials, API quota) can be resumed with `--resume`. Code bugs cannot be bypassed:

| Failure type | `resume` | `force-accept` |
|-------------|----------|----------------|
| Rate limit / 429 / credentials | Allowed | N/A |
| Review revision (code bug) | **Denied** | Allowed (logged as operator override) |
| Agent failure (non-infra) | **Denied** | N/A |

The engine tags each failure with `failureClass: "infra"` or `"code"`. Resume checks this tag and refuses to skip code issues. An escape hatch `--force-infra` exists for misclassified failures, but is logged in the event trail.

## Phase 7: Integration Testing

Always required. Uses code-driven test runners (not agents) for test execution, agents for analysis and fixes.

### Architecture

```
P7.0 (runner) — run-all-tests via run-review.js
  ↓
P7.1 (agent) — analyze results → verdict (approved/revision/blocked)
  ├─ approved → P7.2 publish REVIEW.md → COMPLETE
  ├─ revision → P7.F1 fix code → P7.F2 verify → back to P7.0
  └─ blocked → BLOCKED
```

### Test Execution (P7.0)

Tests are executed by `run-review.js` — a code-driven orchestrator, not an agent. This ensures:
- Every test in `test-registry.json` MUST produce a result (missing = FAIL)
- Deterministic execution order (unit → integration → screenshot)
- Server lifecycle managed automatically (start → wait ready → run → stop)

### Analysis (P7.1)

Agent classifies each failure:
- **code-bug**: wrong response shape, missing middleware, logic error → triggers fix loop
- **infra-gap**: missing Playwright, missing runner file → warning, not fixable by agent
- **test-plan-issue**: test expects something the contract doesn't define → not a code bug

### Coverage Gate

- **< 70% of registered tests have results** → verdict: `blocked` (test run incomplete)
- **Zero E2E tests (F-xx) executed** → verdict: `blocked`
- Agent must count coverage before classifying failures

### Self-Repair Loop

P7.1 revision → P7.F1 (fix code, same as Phase 6 fix-batch) → P7.F2 (verify app loads) → P7.0 (re-run ALL tests) → P7.1 (re-analyze). Stagnation detection applies (same failures 3x → blocked).

### Regression Guard

Phase 7 runs the FULL test suite — all tests from initial build + all tests from previous features. Never just new feature tests. This catches regressions introduced by new code.

## Phase 8: Ship

Ship safely. The Coordinator executes this phase directly (no sub-agent needed).

### Ship Procedure

1. **Verify gate**: Confirm `REVIEW.md` contains a PASS verdict. Do not ship on FAIL or incomplete review.
2. **Branch**: Create a feature branch from current HEAD if not already on one: `git checkout -b coding-agent/<track>-<short-description>`
3. **Stage**: `git add` only files touched by Phase 6 execution. Never `git add -A`. Never stage `.coding-agent/` artifacts.
4. **Commit**: Use a descriptive commit message summarizing what was built/fixed and why.
5. **Push**: `git push -u origin HEAD`
6. **PR**: Use `gh pr create` with a summary derived from `REQUIREMENTS.md` and `REVIEW.md`.
7. **In interactive mode**: Ask the user before push and PR creation.
8. **In autopilot mode**: Push and create PR automatically, but never force-push.

### What NOT to commit

- `.coding-agent/` directory (pipeline artifacts are ephemeral working state)
- Unrelated files not touched by this run
- Temporary test outputs

If the target repo defines a repo-specific commit workflow (e.g., conventional commits, signed commits), follow it. Otherwise use the generic pattern above.

## Feature Queue (Incremental Development)

For adding multiple features to an existing codebase, use the feature queue pattern instead of a single monolithic run.

### feature-queue.json

Declare all features in `.coding-agent/feature-queue.json`:

```json
{
  "version": 1,
  "codebase": "incremental",
  "features": [
    {
      "id": "feature-name",
      "name": "Human-readable Name",
      "track": "product|backend|tooling",
      "priority": 1,
      "status": "pending|in-progress|completed|abandoned",
      "requirements": {
        "summary": "One-line description",
        "personas": ["Wei", "Sarah"],
        "userStory": "As [persona], I want [action] so that [outcome]",
        "scope": ["What to build"],
        "outOfScope": ["What NOT to build"],
        "acceptanceCriteria": ["Testable conditions for done"]
      },
      "dependsOn": ["other-feature-id"],
      "phases": {},
      "completedAt": null
    }
  ]
}
```

### Execution

```bash
# Run a specific feature's phase
node checkpoint-runner.mjs --feature job-alert --phase 1

# Check status
node checkpoint-runner.mjs --feature job-alert --phase 6 --status
```

### Artifact Isolation (Copy-on-Write)

Each feature works on isolated copies of design artifacts:

1. **Feature starts** → engine COPIES global artifacts to `features/{id}/`
2. **During execution** → all phases read/write within the feature directory
3. **Phase 8 Ship** → engine PROMOTES feature artifacts back to global
4. **Next feature** → COPIES the updated global (inherits all prior features)

```
Feature 1 starts:
  COPY .coding-agent/SYSTEM_DESIGN.md → features/job-alert/SYSTEM_DESIGN.md
  Feature 1 Phase 2 reads and extends the copy → v2
  Feature 1 Phase 8 PROMOTES → global becomes v2

Feature 2 starts:
  COPY .coding-agent/SYSTEM_DESIGN.md (v2) → features/resume-opt/SYSTEM_DESIGN.md
```

No merge needed — features are strictly sequential, one at a time.

### Incremental Mode Rules

When `codebase: "incremental"`, each phase follows these rules:

| Phase | Read First | Then Do |
|-------|-----------|---------|
| 0.5 | Existing PERSONA_RESEARCH.md | Research this feature's specific persona needs |
| 1 | Existing VISION.md + code | Append new feature scope (don't rewrite) |
| 2 | Existing SYSTEM_DESIGN.md + code | Design extensions only |
| 2.5 | Existing CONTRACT + code | Append new endpoints |
| 3 | Existing DESIGN.md | Design only new/modified pages |
| 5 | Existing WBS.md | New tasks reference existing files as "modify" |
| 6 | Existing code (PHASE 1 — UNDERSTAND) | Extend, not rewrite |
| 7 | ALL tests (old + new) | Regression guard |

### Accumulation Rules

- **Test registry**: append only. Phase 5.5 adds new tests. Phase 7 runs ALL tests.
- **Resource manifest**: append only. New feature resources added at Phase 8.
- **Contract**: new endpoints appended. Existing endpoints unchanged.

### Abandoned Features

If a feature is abandoned mid-pipeline:
- Feature directory can be deleted — global artifacts are untouched
- Code changes (if any from Phase 6) need `git reset` to undo
- Feature status set to `"abandoned"` in queue
- Next feature proceeds from clean global state

## Prompt Overlay Layers

Prompts are constructed from three layers, merged in order:

```
1. Generic base    — engine/registry/phase{N}-prompts.json (universal rules)
2. Auto overlay    — phase{N}/prompts-project.json (generated by P4.0 from CONTRACT)
3. Manual overlay  — phase{N}/prompts-project-manual.json (hand-written, persistent)
```

- Arrays are **appended** (not replaced) at each layer
- Manual overlay is **never auto-overwritten** by the pipeline
- P4.0 regenerates the auto overlay each run — safe to overwrite
- Hand-written project rules go in `prompts-project-manual.json`

## Debate Protocol

Every dual-expert phase uses the same controlled protocol.

### Standard Debate Round

```text
Round N
  Expert A drafts
    ->
  Expert B challenges
    ->
  Expert A revises and answers each issue
    ->
  Expert B re-scores and returns verdict
```

### Implementation — Context Threading

Each Agent call is stateless — a new sub-agent has no memory of prior rounds. The Coordinator must thread context explicitly by embedding prior-round outputs into each new agent's prompt.

#### Round 1 (4 agent calls):

1. **Expert A draft**: Spawn Agent with Expert A role + upstream artifact file paths → Agent reads files, writes draft to `debates/DEBATE_P<N>.md` and the artifact file.
2. **Expert B challenge**: Spawn Agent with Expert B role. Prompt must include: "Read `<artifact_path>` (Expert A's draft)." → Agent writes challenge section to `debates/DEBATE_P<N>.md`.
3. **Expert A revision**: Spawn Agent with Expert A role. Prompt must include: "Read `<artifact_path>` (your previous draft) and the Expert B challenge section in `debates/DEBATE_P<N>.md`. Revise the artifact to address each issue." → Agent updates the artifact file.
4. **Expert B verdict**: Spawn Agent with Expert B role. Prompt must include: "Read the revised `<artifact_path>` and all prior rounds in `debates/DEBATE_P<N>.md`. Score and issue verdict." → Agent appends verdict to `debates/DEBATE_P<N>.md`.

#### Round 2+ (if REVISE):

Same pattern, but each agent prompt must instruct the agent to read the full `debates/DEBATE_P<N>.md` (which now contains all prior rounds) before acting. The Coordinator appends a round header before dispatching.

#### Context Threading Rules:

- **Never rely on agent memory.** Every agent call must be self-contained with file paths to read.
- **Debate log is the shared memory.** `debates/DEBATE_P<N>.md` accumulates all rounds. Each agent reads it for context.
- **Artifact file is the live document.** Expert A always updates the same artifact file. Expert B always reads the latest version.
- **Coordinator is the glue.** Between agent calls, the Coordinator verifies files were written, appends round headers, and constructs the next prompt.
- **Optimization**: For simple S-complexity debates, the Coordinator may combine Steps 1-2 (draft + challenge) or Steps 3-4 (revision + verdict) into a single agent with both roles, if the combined prompt stays under budget.

### Required Round Output

Each round must produce:

- the current draft or revision
- a concrete issue list
- Expert A responses to each issue
- a `1-10` score
- a verdict: `APPROVED`, `REVISE`, or `REJECT`

### Debate Rules

- Step 1: `Expert A` drafts the artifact or review.
- Step 2: `Expert B` challenges with at least `3` specific issues unless the draft is nearly ready; if fewer than `3`, say why.
- Step 3: `Expert A` revises and responds issue-by-issue.
- Step 4: `Expert B` re-scores and returns `APPROVED`, `REVISE`, or `REJECT`.
- Max `3` rounds per phase.
- Exit only on `APPROVED` or escalation.
- Save all rounds to the phase debate log: `debates/DEBATE_P*.md`.

Use this minimum structure in each debate log:

```markdown
## Round N - Expert A Draft or Revision

## Round N - Expert B Challenge
- Issue 1:
- Issue 2:
- Issue 3:
- Score:
- Verdict:

## Decision Record
- Proposed by:
- Challenged by:
- Final:
- Rationale:
```

## Chain Escalation

Use chain escalation to walk up the artifact dependency chain when the current phase cannot converge on its own.

```text
Current phase after Round 2
        |
        +-- score gap <= 3 and issue list is shrinking -> allow Round 3
        |
        +-- score gap > 3 or core dispute is still unresolved
                |
                v
        Identify the upstream artifact causing the dispute
                |
                v
        Recall the upstream Expert A
        Read upstream artifact + upstream debate log
                |
                v
        Context Restoration
        Explain original intent, hard constraints, and allowed flex
                |
                v
        Return to current phase for one last focused re-evaluation
```

### Trigger Rules

| Trigger | Action |
|---------|--------|
| Round 2 score gap `> 3` | Trigger chain escalation |
| Core dispute still unclear after Round 2 | Trigger chain escalation |
| Round 3 still not approved | Escalate to user in `interactive`; coordinator decides in `autopilot` |

### Context Restoration Input

The recalled upstream expert must read:

- the upstream artifact that created the disputed assumption
- the upstream debate log for that artifact
- the current unresolved dispute

The upstream expert does not re-run the full upstream phase. The goal is to clarify intent and boundaries, not restart the whole pipeline.

## Phase 7 Review Matrix

### Common Review Dimensions

| Dimension | Purpose |
|-----------|---------|
| Technical | Code quality, architecture alignment, correctness against plan |
| Functional | WBS completion and test-matrix acceptance |
| Risk/Security | Security, resilience, concurrency, failure handling |
| Surface | Chosen by `surface` |

### Surface Dimension Matrix

| Surface | Common Dimensions | Surface Dimension |
|---------|-------------------|-------------------|
| `ui` | Technical / Functional / Risk | Run dev server, navigate pages, check layout, component presence, interaction states |
| `api` | Technical / Functional / Risk | Start service, run `contract` and `function-run` cases, validate responses and persisted data |
| `cli` | Technical / Functional / Risk | Execute commands, capture `stdout`/`stderr`, compare `golden-output` |
| `worker` | Technical / Functional / Risk | Start app or worker, trigger jobs, wait for completion, inspect logs/status/side effects |
| `docs` | Technical / Functional / Risk | Build or render docs, check links, validate config, run sandboxed example commands |
| `mobile` | Technical / Functional / Risk | Build and test, execute flows, verify layout and interaction |

### Review Groups

| Group | Role Set | Debate? |
|-------|----------|---------|
| 1 | `Code Reviewer` + `Second Reviewer` | Yes |
| 2 | `Architect` + `Security` | Yes |
| 3 | `QA Lead` + `Gap Checker` or functional reviewer pair | Yes |
| 4 | Surface-specific primary reviewer pair | Yes |
| 5 | Additional risk or resilience reviewer pair if needed | Yes |
| 6 | Additional track-specific reviewer pair if needed | Yes |
| 7 | Final cross-check reviewer pair if needed | Yes |
| 8 | Surface-specific independent verifier | No |
| 9 | Extra independent verifier such as browser QA, persona run, or device check | No |

Apply only the groups required by the selected track and surface. Do not fabricate unused reviewers just to fill slots.

| Track + Complexity | Recommended Groups |
|--------------------|--------------------|
| `product-L/XL` | `1, 2, 3, 4, 8, 9` |
| `product-S/M` | `1, 2, 3, 4` |
| `backend-M/L` | `1, 2, 3` |
| `backend-S` | `1, 3` |
| `tooling-M/L` | `1, 2, 3, 4` |
| `tooling-S` | `1, 3` |
| `patch-S` | `1, 3` |

Groups `5-7` are optional escalation groups only for unusual risk, cross-module coupling, or novel surface work.

### Surface-Specific Reviewers

| Surface | Debate Pair | Independent Verifier(s) |
|---------|-------------|-------------------------|
| `ui` | `UI/UX Expert` + `Designer` | `Browser QA Agent`, `Persona Agents` |
| `api` | `API Contract Reviewer` + `Integration Reviewer` | contract or traffic verifier |
| `cli` | `CLI UX Reviewer` + `Tooling Reviewer` | snapshot verifier |
| `worker` | `Lifecycle Reviewer` + `Reliability Reviewer` | log/assertion verifier |
| `docs` | `Docs Reviewer` + `Config Reviewer` | link/example checker |
| `mobile` | `Mobile UX Reviewer` + `Platform Reviewer` | device verifier |

### Surface Verification Agent Rules

Surface verification agents are **write-enabled** (they need Bash to run commands, start servers, execute tests). Dispatch them as:

```
Agent(
  subagent_type: "general-purpose",
  description: "Verifier - <surface> <dimension>",
  prompt: "<VERIFIER_PROMPT>"
)
```

Each verifier agent has access to Bash, Read, Grep, and Glob tools. It can start services, run tests, execute CLI commands, and inspect outputs. The agent must report results as structured PASS/FAIL entries. The Coordinator collects these results and writes them into `REVIEW.md`.

### UI Surface Verification Procedure

For `ui` surface verification, use this exact execution procedure.

**Browser QA Agent**:

1. Start the dev server with `npm run dev` or the repo-appropriate equivalent from the plan.
2. Navigate to every page defined in `DESIGN.md`.
3. Execute every `screenshot` case in `## Surface Tests`.
4. Capture full-page screenshots for each page at:
   - desktop: `1440px`
   - mobile: `375px`
5. Execute every `screenshot-async` case by capturing state before the async action and again after the async state settles.
6. Execute every `visual-sanity` case by feeding the relevant screenshots to the model for visual defect review.
7. Compare the live page and screenshots against the `DESIGN.md` wireframe and component expectations.
8. If `artifacts/mockups/approved/` or `.coding-agent/phase3/approved/` exists, compare each approved mockup against the corresponding live screenshot to verify that the implementation faithfully reflects the Phase 3 design intent. Report visual alignment or deviation for each page.
9. Verify:
   - layout alignment
   - component presence
   - interaction states required by the design and test plan
   - element overlap
   - blank regions
   - text overflow or truncation
   - stuck loading indicators
   - post-interaction state such as disabled buttons, dismissed modals, and toasts
10. Report each page using: page name, screenshot paths, `PASS` / `FAIL`, concrete difference description.
11. Route any failed case through the existing Phase 7 failure loop.

**Persona Agents** (for `product` track only):

1. Run sequentially. Never run persona flows in parallel.
2. Each persona executes its primary user flow from `PERSONA_RESEARCH.md`.
3. Whenever a friction point is encountered, capture a screenshot immediately and record its path.
4. Report:
   - flow name
   - user steps taken
   - friction points
   - screenshot paths
   - `PASS` / `FAIL`
5. Route any failed persona flow through the existing Phase 7 failure loop.

### Mobile Surface Verification Procedure

For `mobile` surface verification, use this exact execution procedure.

1. Start the simulator, emulator, or connected device build using the repo-appropriate command.
2. Launch the app and execute every declared mobile flow in `## Surface Tests`.
3. Capture screenshots for the required states and transitions.
4. Verify:
   - layout
   - interaction behavior
   - expected state transitions
   - required device-specific behavior
5. Record the flow name, device or simulator target, screenshot paths, and `PASS` / `FAIL`.
6. Route any failed case through the existing Phase 7 failure loop.

### API Surface Verification Procedure

For `api` surface verification:

1. Agent starts the app or service with the repo-appropriate command via Bash.
2. Execute every `contract` case from `## Surface Tests` using curl or the project's test runner.
3. Execute every `function-run` case by calling the real API flow.
4. Verify response body, status code, error handling, persisted data.
5. Record endpoint, command, result, and `PASS` / `FAIL`.
6. Route any failure through the Phase 7 failure loop.

### CLI Surface Verification Procedure

For `cli` surface verification:

1. Run each CLI command declared in `golden-output` or `function-run` cases.
2. Capture `stdout`, `stderr`, exit code.
3. Compare `golden-output` cases against expected snapshot.
4. Record command, outputs, and `PASS` / `FAIL`.
5. Route any failure through the Phase 7 failure loop.

### Worker Surface Verification Procedure

For `worker` surface verification:

1. Start the worker process using the repo-appropriate command.
2. Trigger each job or background workflow.
3. Wait for completion or timeout.
4. Verify logs, status transitions, retry behavior, side effects.
5. Record job name, result, and `PASS` / `FAIL`.
6. Route any failure through the Phase 7 failure loop.

### Docs Surface Verification Procedure

For `docs` surface verification:

1. Build or render docs.
2. Execute link checks and config validation.
3. For `function-run` examples, run in sandboxed environment.
4. Hard safety rule: example code must not modify filesystem outside workspace.
5. Record doc page, result, and `PASS` / `FAIL`.
6. Route any failure through the Phase 7 failure loop.

## Failure Routing and Rework

### Phase 6 Failures (Self-Repair)

Minor and moderate code issues in Phase 6 are handled automatically by the self-repair loop (see Phase 6 section). The Coordinator does not need to intervene unless:

- The loop reaches stagnation (same FAIL dimensions 3 times in a row)
- The reviewer returns `blocked` (architectural issue beyond patching)

In these cases, route the failure through the severity table below.

### Severity to Rollback Depth

| Severity | Default Rollback Depth | Typical Meaning |
|----------|------------------------|-----------------|
| `Critical` | Back to `Phase 2/3/4` | Design, architecture, contract, or core security flaw |
| `Major` | Back to `Phase 4/5/6` | Planning, task breakdown, implementation drift |
| `Minor` | Stay in current review loop | Small fix, wording, layout, narrow test gap |

### Failure Routing Table

| Failure Type | Recall Who | Read What |
|--------------|-----------|-----------|
| Code quality / implementation drift | `Executor` + `Code Reviewer` | code diff, `PLAN_OUTPUT.md`, `WBS.md` |
| Architecture / contract mismatch | `Architect` + `Security` | `SYSTEM_DESIGN.md`, `debates/DEBATE_P2.md` |
| Functional gap | `QA Lead` + `Eng Lead` + `Gap Checker` | `PLAN_OUTPUT.md`, `WBS.md`, `TEST_PLAN.md` |
| UI or surface mismatch | surface owner pair | `DESIGN.md` or surface design artifact, surface test plan |
| Risk / resilience issue | `Security` + appropriate domain owner | design artifact, risk section, failing logs/tests |

### Escalation Log Rules

When Phase 7 enters rework, create or append `ESCALATION_LOG.md`.

Each escalation round must record:

- failed items
- failure type
- severity
- recalled experts
- documents read
- diagnosis
- fix applied
- verification result

Max `5` escalation rounds in Phase 7. After that:

- `interactive`: stop and ask the user to decide
- `autopilot`: coordinator records the final ruling and why

## Prompt Packaging Rules

Subagents should receive only the minimum input set required for their phase or batch.

### Default Prompt Pack

- `RUN_PROFILE.md` summary
- the current phase artifact or current WBS batch
- only the referenced `file.md#anchor` sections
- the matching portion of `TEST_PLAN.md`
- only the decision records relevant to the current work

### Executor Pack Budget

- Target total: `<= 8k tokens`
- Soft limit: `<= 12k tokens`
- Hard stop: `<= 16k tokens`
- Prefer splitting the batch over compressing anchor fidelity

### Never Pass by Default

- full debate logs
- full upstream artifacts
- unrelated personas, wireframes, or tests
- the entire repo or unrelated file trees

Only load a full debate log during chain escalation or explicit context restoration.

## Hard Rules

- Do not write code directly. Delegate to Executor sub-agents.
- User requirements are sacred. Do not remove or demote explicit user requirements.
- User-selected tech choices are sacred unless the user changes them.
- Keep all agent-to-agent prompts, artifacts, and logs in English.
- Reply to the user in the user's language.
- Do not let complexity shortcuts break artifact closure.
- Do not proceed to a downstream phase if its declared inputs do not exist.
- Do not bypass `Gap Checker` or debate verdicts just to keep momentum.
- Do not force UI research, wireframes, or screenshot checks into non-UI work.
- Parallelize independent work freely, but keep debates and dependent batches sequential. Prefer fewer well-scoped agents over many tiny ones to manage token cost.
- Do not push directly to `main` or use force-push as part of the generic ship flow.
