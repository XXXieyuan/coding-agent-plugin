#!/bin/bash
set -euo pipefail

# General checkpoint engine operator control.
# Usage:
#   checkpoint-ctl.sh --phase <N> <command> [args...]
#
# Commands:
#   status                        Show current run progress
#   resume                        Clear lock and restart from current checkpoint
#   skip <checkpoint_id>          Mark checkpoint as skipped, advance
#   abort                         Mark run as aborted
#   force-accept <checkpoint_id>  Override failed review to approved

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WORKSPACE_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PHASE=""
COMMAND=""
CHECKPOINT_ID=""

# Parse arguments
while [[ $# -gt 0 ]]; do
  case "$1" in
    --phase)
      PHASE="${2:?missing value for --phase}"
      shift 2
      ;;
    --workspace-root)
      WORKSPACE_ROOT="${2:?missing value for --workspace-root}"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: checkpoint-ctl.sh --phase <N> <command> [checkpoint_id]

Commands:
  status                        Show current run progress
  resume                        Clear lock and resume execution
  skip <checkpoint_id>          Skip a checkpoint
  abort                         Abort the run
  force-accept <checkpoint_id>  Override a review verdict to approved

Examples:
  checkpoint-ctl.sh --phase 3 status
  checkpoint-ctl.sh --phase 3 skip P3.2
  checkpoint-ctl.sh --phase 3 force-accept P3.landing-home.2
  checkpoint-ctl.sh --phase 3 resume
  checkpoint-ctl.sh --phase 3 abort
EOF
      exit 0
      ;;
    status|resume|abort)
      COMMAND="$1"
      shift
      ;;
    skip|force-accept)
      COMMAND="$1"
      CHECKPOINT_ID="${2:?missing checkpoint_id for $1}"
      shift 2
      ;;
    *)
      if [[ -z "$COMMAND" ]]; then
        COMMAND="$1"
        shift
      elif [[ -z "$CHECKPOINT_ID" ]]; then
        CHECKPOINT_ID="$1"
        shift
      else
        echo "Unknown argument: $1" >&2
        exit 1
      fi
      ;;
  esac
done

if [[ -z "$PHASE" ]]; then
  echo "Error: --phase is required" >&2
  exit 1
fi
if [[ -z "$COMMAND" ]]; then
  echo "Error: command is required (status|resume|skip|abort|force-accept)" >&2
  exit 1
fi

PHASE_DIR="$WORKSPACE_ROOT/.coding-agent/phase${PHASE}"

# Find latest run directory
find_latest_run() {
  local latest
  latest=$(ls -1d "$PHASE_DIR/runs/"phase*-* 2>/dev/null | sort -r | head -1)
  if [[ -z "$latest" ]]; then
    echo "No runs found in $PHASE_DIR/runs/" >&2
    exit 1
  fi
  echo "$latest"
}

case "$COMMAND" in
  status)
    RUN_DIR=$(find_latest_run)
    PROGRESS="$RUN_DIR/progress.json"
    if [[ ! -f "$PROGRESS" ]]; then
      echo "No progress.json found in $RUN_DIR"
      exit 1
    fi
    node -e "
      const p = require('$PROGRESS');
      console.log('Phase:', p.phase, '| Run:', p.runId);
      console.log('State:', p.state);
      console.log('Current:', p.currentCheckpointId || '(none)');
      console.log('Updated:', p.updatedAt);
      const states = p.checkpointStates || {};
      const counts = {};
      Object.values(states).forEach(s => { counts[s] = (counts[s]||0)+1; });
      console.log('Checkpoints:', JSON.stringify(counts));
      if (p.blockedCheckpointId) console.log('Blocked at:', p.blockedCheckpointId);
      if (p.failedCheckpointId) console.log('Failed at:', p.failedCheckpointId);
      if (p.lastError) console.log('Error:', p.lastError);
    "
    ;;

  resume)
    RUN_DIR=$(find_latest_run)
    LOCK_DIR="$RUN_DIR/.lock"
    if [[ -d "$LOCK_DIR" ]]; then
      rm -rf "$LOCK_DIR"
      echo "Lock cleared."
    fi
    node -e "
      const fs = require('fs');
      const p = JSON.parse(fs.readFileSync('$RUN_DIR/progress.json', 'utf8'));
      if (p.state === 'blocked' || p.state === 'failed') {
        const isInfra = p.failureClass === 'infra' ||
          (p.lastError && /rate.?limit|quota|usage|429|credential|auth.*fail|RATE_LIMITED/i.test(p.lastError));
        if (!isInfra) {
          console.error('');
          console.error('══════════════════════════════════════════════════════');
          console.error('  RESUME DENIED: this is a code issue, not infra.');
          console.error('══════════════════════════════════════════════════════');
          console.error('State:', p.state);
          if (p.blockedCheckpointId) console.error('Blocked at:', p.blockedCheckpointId);
          if (p.failedCheckpointId) console.error('Failed at:', p.failedCheckpointId);
          if (p.lastError) console.error('Error:', p.lastError);
          console.error('');
          console.error('Fix the code issues first, then resume.');
          console.error('If you are certain this is an infra issue, use:');
          console.error('  node $SCRIPT_DIR/checkpoint-runner.mjs --phase $PHASE --resume --force-infra');
          process.exit(1);
        }
        p.state = 'running';
        p.blockedCheckpointId = null;
        p.failedCheckpointId = null;
        p.lastError = null;
        p.failureClass = null;
        p.updatedAt = new Date().toISOString();
        fs.writeFileSync('$RUN_DIR/progress.json', JSON.stringify(p, null, 2));
        console.log('State reset to running (infra issue cleared). Current checkpoint:', p.currentCheckpointId);
      } else {
        console.log('State is already:', p.state);
      }
    "
    echo "Run: node $SCRIPT_DIR/checkpoint-runner.mjs --phase $PHASE --resume"
    ;;

  skip)
    RUN_DIR=$(find_latest_run)
    node -e "
      const fs = require('fs');
      const p = JSON.parse(fs.readFileSync('$RUN_DIR/progress.json', 'utf8'));
      const g = JSON.parse(fs.readFileSync('$RUN_DIR/checkpoints.json', 'utf8'));
      const cp = g.checkpoints.find(c => c.id === '$CHECKPOINT_ID');
      if (!cp) { console.error('Checkpoint not found: $CHECKPOINT_ID'); process.exit(1); }
      p.checkpointStates['$CHECKPOINT_ID'] = 'skipped';
      const next = cp.transitions.success || cp.transitions.approved || null;
      if (next && !next.startsWith('__')) {
        p.currentCheckpointId = next;
      }
      p.state = 'running';
      p.updatedAt = new Date().toISOString();
      fs.writeFileSync('$RUN_DIR/progress.json', JSON.stringify(p, null, 2));
      fs.appendFileSync('$RUN_DIR/events.jsonl',
        JSON.stringify({version:1, ts:new Date().toISOString(), type:'operator_action', action:'skip', checkpointId:'$CHECKPOINT_ID'}) + '\n');
      console.log('Skipped $CHECKPOINT_ID. Next:', p.currentCheckpointId);
    "
    ;;

  abort)
    RUN_DIR=$(find_latest_run)
    node -e "
      const fs = require('fs');
      const p = JSON.parse(fs.readFileSync('$RUN_DIR/progress.json', 'utf8'));
      p.state = 'aborted';
      p.updatedAt = new Date().toISOString();
      fs.writeFileSync('$RUN_DIR/progress.json', JSON.stringify(p, null, 2));
      fs.appendFileSync('$RUN_DIR/events.jsonl',
        JSON.stringify({version:1, ts:new Date().toISOString(), type:'run_finished', status:'aborted'}) + '\n');
      console.log('Run aborted.');
    "
    LOCK_DIR="$RUN_DIR/.lock"
    [[ -d "$LOCK_DIR" ]] && rm -rf "$LOCK_DIR"
    ;;

  force-accept)
    RUN_DIR=$(find_latest_run)
    node -e "
      const fs = require('fs');
      const path = require('path');
      const p = JSON.parse(fs.readFileSync('$RUN_DIR/progress.json', 'utf8'));
      const g = JSON.parse(fs.readFileSync('$RUN_DIR/checkpoints.json', 'utf8'));
      const cp = g.checkpoints.find(c => c.id === '$CHECKPOINT_ID');
      if (!cp) { console.error('Checkpoint not found: $CHECKPOINT_ID'); process.exit(1); }
      if (cp.kind !== 'review') { console.error('force-accept only works on review checkpoints'); process.exit(1); }
      // Write synthetic verdict
      const resultDir = path.join('$RUN_DIR', 'results', '$CHECKPOINT_ID');
      fs.mkdirSync(resultDir, { recursive: true });
      const verdict = {
        checkpoint_id: '$CHECKPOINT_ID',
        verdict: 'approved',
        summary: 'Force-accepted by operator.',
        reasons: ['Operator override.'],
        target_ref: cp.authoritativeInputs?.[0] || 'unknown',
        next_hint: 'Proceeding via operator force-accept.'
      };
      fs.writeFileSync(path.join(resultDir, 'verdict.json'), JSON.stringify(verdict, null, 2));
      // Transition
      p.checkpointStates['$CHECKPOINT_ID'] = 'succeeded';
      const next = cp.transitions.approved || cp.transitions.success;
      if (next && !next.startsWith('__')) {
        p.currentCheckpointId = next;
      } else if (next === '__COMPLETE__') {
        p.state = 'completed';
        p.currentCheckpointId = null;
      }
      p.state = p.state === 'completed' ? 'completed' : 'running';
      p.updatedAt = new Date().toISOString();
      fs.writeFileSync('$RUN_DIR/progress.json', JSON.stringify(p, null, 2));
      fs.appendFileSync('$RUN_DIR/events.jsonl',
        JSON.stringify({version:1, ts:new Date().toISOString(), type:'operator_action', action:'force-accept', checkpointId:'$CHECKPOINT_ID'}) + '\n');
      console.log('Force-accepted $CHECKPOINT_ID. Next:', p.currentCheckpointId || '(complete)');
    "
    ;;

  *)
    echo "Unknown command: $COMMAND" >&2
    exit 1
    ;;
esac
