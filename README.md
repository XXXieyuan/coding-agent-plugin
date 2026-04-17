# coding-agent

Multi-track coding and product-delivery orchestrator for Claude Code. Routes tasks through `product`, `backend`, `tooling`, or `patch` tracks with expert debate, WBS planning, test plans, and review loops.

## What it is

`coding-agent` is a Claude Code skill that turns a single user request into a multi-phase pipeline:

```
Intake -> Vision -> System Design -> Surface Design -> Plan -> WBS -> Test Plan -> Execute -> Review -> Ship
```

Each phase uses named expert sub-agents (CEO, Architect, Security, Eng Lead, QA Lead, etc.) that debate in sequential rounds. A checkpoint engine drives the state machine, so no phase is skipped and every phase has a clear artifact.

Use for: substantial build, refactor, review, or bugfix work. Skip for: tiny direct edits.

## Contents

```
.
├── .claude-plugin/plugin.json         # Plugin metadata
├── skills/coding-agent/
│   ├── SKILL.md                       # The orchestration protocol (~1300 lines)
│   └── engine/                        # Checkpoint engine runtime
│       ├── checkpoint-runner.mjs      # Core state machine
│       ├── checkpoint-lib.mjs         # Atomic I/O, locks, events
│       ├── checkpoint-planner.mjs     # Graph build/validate/expand
│       ├── checkpoint-ctl.sh          # Operator control (resume/skip/force-accept)
│       ├── feature-queue.mjs          # Incremental feature queue
│       ├── resource-gate.mjs          # Pre-execution resource validation
│       ├── executors/                 # agent/script/file executors
│       └── registry/                  # Per-phase checkpoint graphs + prompts
└── README.md
```

## Install

### Via `/plugin` command (recommended)

In any Claude Code session:

```
/plugin marketplace add XXXieyuan/coding-agent-plugin
/plugin install coding-agent@XXXieyuan
```

### Manual install

Clone the repo into your Claude Code plugins cache:

```bash
mkdir -p ~/.claude/plugins/cache/local/coding-agent
git clone https://github.com/XXXieyuan/coding-agent-plugin.git \
  ~/.claude/plugins/cache/local/coding-agent/1.0.0
```

Then register it in `~/.claude/plugins/installed_plugins.json`:

```json
{
  "version": 2,
  "plugins": {
    "coding-agent@local": [
      {
        "scope": "user",
        "installPath": "/absolute/path/to/~/.claude/plugins/cache/local/coding-agent/1.0.0",
        "version": "1.0.0",
        "installedAt": "2026-04-17T00:00:00.000Z",
        "lastUpdated": "2026-04-17T00:00:00.000Z"
      }
    ]
  }
}
```

And enable it in `~/.claude/settings.json`:

```json
{
  "enabledPlugins": {
    "coding-agent@local": true
  }
}
```

Restart Claude Code after editing config files.

## Using the skill

In any Claude Code session after the plugin is installed, trigger the skill:

- Explicitly: `/coding-agent build a feature that does X`
- Implicitly: give Claude a substantial build/refactor/review request and let it decide

Claude will act as Coordinator, generate `REQUIREMENTS.md` and `RUN_PROFILE.md`, then dispatch expert sub-agents through the pipeline.

## Runtime requirements

To actually run the checkpoint engine in a project, that project needs:

- Node.js ≥ 20
- Python 3 (for scraper-related work)
- A writable `.coding-agent/` directory in the project root — first run creates this

The engine binaries live inside the plugin at `~/.claude/plugins/cache/local/coding-agent/1.0.0/skills/coding-agent/engine/`. To run them against a project, either:

- Have Claude (Coordinator) invoke them via absolute plugin path, or
- Bootstrap a new project by copying `engine/` into `<project>/.coding-agent/engine/`

## License

MIT.
