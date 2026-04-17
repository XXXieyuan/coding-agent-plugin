/**
 * checkpoint-lib.mjs — Low-level utilities for the general checkpoint engine.
 * ES module providing path management, atomic I/O, locking, progress tracking,
 * graph helpers, artifact protection, publishing, and process execution.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

// ── Path & ID Management ────────────────────────────────────────────────────

/** Resolve the engine/ directory from an import.meta.url. */
export function getEngineDir(importMetaUrl) {
  return path.dirname(fileURLToPath(importMetaUrl));
}

/** Create a unique run ID: "phase{N}-{ISO-timestamp}-{3-hex-suffix}". */
export function createRunId(phase) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = Math.random().toString(16).slice(2, 8).padStart(6, '0').slice(0, 6);
  return `phase${phase}-${ts}-${suffix.slice(0, 6)}`;
}

/**
 * Build all standard paths for a run directory.
 * @returns {{ runRoot, workDir, resultsDir, logsDir, lockDir, progressPath, graphPath, eventsPath, publishedPath }}
 */
export function buildRunPaths(phaseDir, runId) {
  const runRoot = path.join(phaseDir, runId);
  return {
    runRoot,
    workDir:       path.join(runRoot, 'work'),
    resultsDir:    path.join(runRoot, 'results'),
    logsDir:       path.join(runRoot, 'logs'),
    lockDir:       path.join(runRoot, '.lock'),
    progressPath:  path.join(runRoot, 'progress.json'),
    graphPath:     path.join(runRoot, 'checkpoints.json'),
    eventsPath:    path.join(runRoot, 'events.jsonl'),
    publishedPath: path.join(runRoot, 'published.json'),
  };
}

/** Create all directories in the run layout (mkdir -p). */
export function ensureRunLayout(paths) {
  for (const dir of [paths.runRoot, paths.workDir, paths.resultsDir, paths.logsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/** Return the result directory for a specific checkpoint. */
export function checkpointResultDir(paths, checkpointId) {
  return path.join(paths.resultsDir, checkpointId);
}

/** Return the log file path for a specific checkpoint. */
export function checkpointLogPath(paths, checkpointId) {
  return path.join(paths.logsDir, `${checkpointId}.log`);
}

// ── Atomic File I/O ─────────────────────────────────────────────────────────

/**
 * Write text atomically: write to a temp file then rename.
 * On Windows, retries once after 100ms if rename fails with EPERM.
 */
export async function atomicWriteText(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  await fsp.writeFile(tmpPath, content, 'utf-8');
  // On Windows, renameSync can't overwrite an existing file if it's locked.
  // Try rename, fall back to delete-then-rename, fall back to direct write.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      // Try to remove existing file first (Windows-safe)
      try { fs.unlinkSync(filePath); } catch { /* file may not exist */ }
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      if (attempt < 2) {
        await new Promise(r => setTimeout(r, 100 * (attempt + 1)));
      } else {
        // Last resort: direct write (not atomic but at least doesn't hang)
        await fsp.writeFile(filePath, content, 'utf-8');
        try { fs.unlinkSync(tmpPath); } catch { /* cleanup tmp */ }
        return;
      }
    }
  }
}

/** Serialize data as JSON and write atomically. */
export async function atomicWriteJson(filePath, data) {
  await atomicWriteText(filePath, JSON.stringify(data, null, 2) + '\n');
}

/** Read and parse a JSON file. */
export async function readJson(filePath) {
  const raw = await fsp.readFile(filePath, 'utf-8');
  return JSON.parse(raw);
}

/** Read a file as UTF-8 text. */
export async function readText(filePath) {
  return fsp.readFile(filePath, 'utf-8');
}

/** Check whether a file exists. */
export async function fileExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Synchronously ensure a directory exists (recursive). */
export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

// ── Lock Mechanism ──────────────────────────────────────────────────────────

/**
 * Acquire an exclusive lock by creating the lock directory atomically.
 * Writes owner.json with pid, hostname, and timestamp.
 * Throws if the lock is already held (EEXIST).
 */
export async function acquireLock(paths) {
  try {
    fs.mkdirSync(paths.lockDir, { recursive: false });
  } catch (err) {
    if (err.code === 'EEXIST') {
      let owner = null;
      try { owner = await readJson(path.join(paths.lockDir, 'owner.json')); } catch {}
      const msg = owner
        ? `Lock held by PID ${owner.pid} on ${owner.hostname} since ${owner.startedAt}`
        : 'Lock directory exists but owner unknown';
      throw new Error(`Cannot acquire lock: ${msg}`);
    }
    throw err;
  }
  const ownerInfo = { pid: process.pid, hostname: os.hostname(), startedAt: new Date().toISOString() };
  await atomicWriteJson(path.join(paths.lockDir, 'owner.json'), ownerInfo);
}

/** Release the lock by removing the lock directory tree. */
export async function releaseLock(paths) {
  await fsp.rm(paths.lockDir, { recursive: true, force: true });
}

// ── Progress Management ─────────────────────────────────────────────────────

/** Load progress.json, returning null if it does not exist. */
export async function loadProgress(paths) {
  try {
    return await readJson(paths.progressPath);
  } catch {
    return null;
  }
}

/** Save progress state atomically. */
export async function saveProgress(paths, progress) {
  progress.updatedAt = new Date().toISOString();
  await atomicWriteJson(paths.progressPath, progress);
}

/**
 * Create initial progress state for a new run.
 * @returns {object} Fresh progress object.
 */
export function createInitialProgress(phase, runId, runMode, startCheckpointId) {
  const now = new Date().toISOString();
  return {
    version: 1,
    phase,
    runId,
    runMode,
    state: 'running',
    currentCheckpointId: startCheckpointId,
    checkpointStates: {},
    retryCounts: {},
    holisticRerouteCounts: {},
    overrideNextCheckpointId: null,
    blockedCheckpointId: null,
    failedCheckpointId: null,
    expanded: false,
    createdAt: now,
    updatedAt: now,
    heartbeatAt: now,
    lastError: null,
    workerPid: process.pid,
  };
}

/** Update the heartbeat timestamp and optional context, then persist. */
export async function updateHeartbeat(paths, progress, context) {
  progress.heartbeatAt = new Date().toISOString();
  if (context) progress.heartbeatContext = context;
  await saveProgress(paths, progress);
}

// ── Graph Management ────────────────────────────────────────────────────────

/** Load the checkpoint graph (checkpoints.json). */
export async function loadGraph(paths) {
  return readJson(paths.graphPath);
}

/** Save the checkpoint graph atomically. */
export async function saveGraph(paths, graph) {
  await atomicWriteJson(paths.graphPath, graph);
}

/** Find a checkpoint by id in the graph; throw if not found. */
export function getCheckpoint(graph, id) {
  const cp = (graph.checkpoints || []).find(c => c.id === id);
  if (!cp) throw new Error(`Checkpoint "${id}" not found in graph`);
  return cp;
}

// ── Event Logging ───────────────────────────────────────────────────────────

/** Append a single event as a JSON line to events.jsonl. */
export async function appendEvent(paths, event) {
  const line = JSON.stringify({ version: 1, ts: new Date().toISOString(), ...event }) + '\n';
  await fsp.appendFile(paths.eventsPath, line, 'utf-8');
}

// ── Artifact Protection ─────────────────────────────────────────────────────

/** Compute SHA-256 hex digest of a single file. */
export async function hashFile(filePath) {
  const content = await fsp.readFile(filePath);
  return createHash('sha256').update(content).digest('hex');
}

/** Compute a composite hash for a directory (sorted concatenation of file hashes). */
export async function hashDir(dirPath) {
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  const hashes = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dirPath, entry.name);
    if (entry.isFile()) {
      hashes.push(await hashFile(full));
    } else if (entry.isDirectory()) {
      hashes.push(await hashDir(full));
    }
  }
  return createHash('sha256').update(hashes.join('')).digest('hex');
}

/**
 * Snapshot canonical artifacts: compute hashes for each path listed in the registry.
 * @returns {Object<string, string>} Map of relative path to SHA-256 hex digest.
 */
export async function snapshotCanonicalArtifacts(workspaceRoot, registry) {
  const artifacts = registry.canonicalArtifacts || [];
  const snapshot = {};
  for (const relPath of artifacts) {
    const full = path.join(workspaceRoot, relPath);
    if (await fileExists(full)) {
      const stat = await fsp.stat(full);
      snapshot[relPath] = stat.isDirectory() ? await hashDir(full) : await hashFile(full);
    }
  }
  return snapshot;
}

/** Assert that canonical artifact hashes have not changed (except allowedPaths). */
export function assertCanonicalSnapshotStable(before, after, allowedPaths = []) {
  const allowed = new Set(allowedPaths);
  for (const [key, hash] of Object.entries(before)) {
    if (allowed.has(key)) continue;
    if (after[key] !== hash) {
      throw new Error(`Canonical artifact changed unexpectedly: ${key} (was ${hash.slice(0, 8)}..., now ${(after[key] || 'MISSING').slice(0, 8)}...)`);
    }
  }
}

// ── Publishing ──────────────────────────────────────────────────────────────

/**
 * Copy a file atomically into the published area and record the action in published.json.
 */
export async function publishFile(paths, checkpointId, sourceRelPath, targetRelPath) {
  const published = await loadPublished(paths);
  const targetFull = path.join(paths.runRoot, targetRelPath);
  ensureDir(path.dirname(targetFull));

  const sourceFull = path.join(paths.workDir, sourceRelPath);
  const content = await fsp.readFile(sourceFull);
  const tmpTarget = `${targetFull}.${process.pid}.tmp`;
  await fsp.writeFile(tmpTarget, content);
  try {
    fs.renameSync(tmpTarget, targetFull);
  } catch (err) {
    if (err.code === 'EPERM') {
      await new Promise(r => setTimeout(r, 100));
      fs.renameSync(tmpTarget, targetFull);
    } else {
      throw err;
    }
  }

  const entry = { checkpointId, sourceRelPath, targetRelPath, publishedAt: new Date().toISOString() };
  published.history.push(entry);
  published.current[targetRelPath] = entry;
  await atomicWriteJson(paths.publishedPath, published);
}

/** Load published.json, returning a default structure if absent. */
export async function loadPublished(paths) {
  try {
    return await readJson(paths.publishedPath);
  } catch {
    return { version: 1, history: [], current: {} };
  }
}

// ── Template Helpers ────────────────────────────────────────────────────────

/** Replace `<run_id>` placeholder in a path template with the actual runId. */
export function materializeRunPath(runId, template) {
  return template.replace(/<run_id>/g, runId);
}

/** Replace `{{key}}` placeholders in a value with values from vars. Handles strings, arrays, objects recursively. */
export function resolveTemplatePlaceholders(template, vars) {
  if (typeof template === 'string') {
    return template.replace(/\{\{(\w+)\}\}/g, (_, key) => (key in vars ? vars[key] : `{{${key}}}`));
  }
  if (Array.isArray(template)) {
    return template.map(item => resolveTemplatePlaceholders(item, vars));
  }
  if (template && typeof template === 'object') {
    return Object.fromEntries(
      Object.entries(template).map(([k, v]) => [k, resolveTemplatePlaceholders(v, vars)])
    );
  }
  return template;
}

// ── Process Execution ───────────────────────────────────────────────────────

/**
 * Spawn a child process, piping stdout+stderr to a log file.
 * @returns {Promise<{code: number|null, stdout: string, stderr: string}>}
 */
export async function runProcessToLog(command, args, { cwd, env, logPath, timeout = 300_000, stdinData } = {}) {
  ensureDir(path.dirname(logPath));
  const logStream = fs.createWriteStream(logPath, { flags: 'a' });
  const stdoutChunks = [];
  const stderrChunks = [];

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: [stdinData ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      // Only use shell for commands that need it (e.g., .cmd shims like claude on Windows).
      // bash/node/python work without shell and shell:true causes issues with quoting and process kill.
      shell: process.platform === 'win32' && !['bash','node','python','python3'].includes(command),
    });

    // Write prompt via stdin if provided (avoids shell arg truncation on Windows)
    if (stdinData && child.stdin) {
      child.stdin.write(stdinData);
      child.stdin.end();
    }

    child.stdout.on('data', chunk => { stdoutChunks.push(chunk); logStream.write(chunk); });
    child.stderr.on('data', chunk => { stderrChunks.push(chunk); logStream.write(chunk); });

    const timer = timeout > 0
      ? setTimeout(() => {
          child.kill('SIGTERM');
          reject(new Error(`Process timed out after ${timeout}ms: ${command} ${args.join(' ')}`));
        }, timeout)
      : null;

    child.on('close', code => {
      if (timer) clearTimeout(timer);
      logStream.end();
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
      });
    });

    child.on('error', err => {
      if (timer) clearTimeout(timer);
      logStream.end();
      reject(err);
    });
  });
}

// ── CLI Argument Parser ─────────────────────────────────────────────────────

/**
 * Simple --key value argument parser.
 * Supports --flag (boolean true), --key value, and --key=value.
 * @returns {Object} Parsed key-value pairs.
 */
export function parseArgs(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const eqIdx = arg.indexOf('=');
    if (eqIdx !== -1) {
      result[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
    } else {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        result[arg.slice(2)] = next;
        i++;
      } else {
        result[arg.slice(2)] = true;
      }
    }
  }
  return result;
}
