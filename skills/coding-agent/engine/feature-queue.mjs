/**
 * feature-queue.mjs — Feature queue management for incremental development.
 *
 * Manages a queue of features declared in feature-queue.json. Each feature
 * runs the full pipeline sequentially. Artifacts are isolated per feature
 * via copy-on-write with Phase 8 promotion.
 *
 * Generic engine module — works with any project's feature-queue.json.
 */

import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { fileExists, readJson, atomicWriteJson, atomicWriteText } from './checkpoint-lib.mjs';

const QUEUE_FILENAME = 'feature-queue.json';
const FEATURES_DIR = 'features';

// Artifacts copied to feature dir at init (reference docs the feature needs to READ)
// These are accumulative docs that contain previous features' sections.
const INIT_COPY_ARTIFACTS = [
  'INTERFACE_CONTRACT.md',   // needs existing endpoints to know what's already built
  'DESIGN.md',               // needs existing pages to know UI state
  'PERSONA_RESEARCH.md',     // shared baseline, read-only
  'PERSONA_STORIES.md',      // shared baseline, read-only
  'SYSTEM_DESIGN.md',        // architecture history (agent reads to understand existing system)
];
// NOT copied (feature creates fresh):
//   VISION.md        — feature writes its own mini vision
//   WBS.md           — feature writes its own tasks (not initial build's)
//   PLAN_OUTPUT.md   — feature writes its own plan
//   TEST_PLAN*.md    — feature writes its own tests (Phase 7 runs global registry for regression)
//   CONTEXT_INDEX.md — feature writes its own
// NOT copied: PLAN_OUTPUT.md, CONTEXT_INDEX.md — feature creates fresh ones

// Artifacts that get APPENDED to global at Phase 8 (with feature header)
const APPEND_ARTIFACTS = [
  'SYSTEM_DESIGN.md',
  'INTERFACE_CONTRACT.md',
  'DESIGN.md',
  'WBS.md',
  'VISION.md',
  'PLAN_OUTPUT.md',
  'TEST_PLAN.md',
  'TEST_PLAN_BACKEND.md',
  'TEST_PLAN_FRONTEND.md',
  'TEST_PLAN_SECURITY.md',
  'TEST_PLAN_E2E.md',
];

// ── Load / Save ────────────────────────────────────────────────────────────

export function getQueuePath(workspaceRoot) {
  return path.join(workspaceRoot, '.coding-agent', QUEUE_FILENAME);
}

export async function loadFeatureQueue(workspaceRoot) {
  const queuePath = getQueuePath(workspaceRoot);
  if (!(await fileExists(queuePath))) return null;
  const queue = await readJson(queuePath);
  if (!queue.features || !Array.isArray(queue.features)) {
    throw new Error(`Invalid feature-queue.json: missing "features" array`);
  }
  return queue;
}

async function saveFeatureQueue(workspaceRoot, queue) {
  await atomicWriteJson(getQueuePath(workspaceRoot), queue);
}

// ── Feature lookup ─────────────────────────────────────────────────────────

export function getFeature(queue, featureId) {
  const feature = queue.features.find(f => f.id === featureId);
  if (!feature) throw new Error(`Feature "${featureId}" not found in queue. Available: ${queue.features.map(f => f.id).join(', ')}`);
  return feature;
}

export function getNextFeature(queue) {
  return queue.features.find(f => f.status === 'pending') || null;
}

// ── Dependency validation ──────────────────────────────────────────────────

export function validateDependencies(queue, featureId) {
  const feature = getFeature(queue, featureId);
  const deps = feature.dependsOn || [];
  const unmet = [];
  for (const depId of deps) {
    const dep = queue.features.find(f => f.id === depId);
    if (!dep) {
      unmet.push({ id: depId, reason: 'not found in queue' });
    } else if (dep.status !== 'completed') {
      unmet.push({ id: depId, reason: `status is "${dep.status}", not "completed"` });
    }
  }
  return { valid: unmet.length === 0, unmet };
}

// ── Status updates ─────────────────────────────────────────────────────────

export async function updateFeatureStatus(workspaceRoot, featureId, status, phaseData) {
  const queue = await loadFeatureQueue(workspaceRoot);
  const feature = getFeature(queue, featureId);
  feature.status = status;
  if (phaseData) {
    if (!feature.phases) feature.phases = {};
    Object.assign(feature.phases, phaseData);
  }
  if (status === 'completed') {
    feature.completedAt = new Date().toISOString();
  }
  await saveFeatureQueue(workspaceRoot, queue);
}

// ── Feature directory management ───────────────────────────────────────────

export function getFeatureDir(workspaceRoot, featureId) {
  return path.join(workspaceRoot, '.coding-agent', FEATURES_DIR, featureId);
}

export function getFeaturePhaseDir(workspaceRoot, featureId, phase) {
  return path.join(getFeatureDir(workspaceRoot, featureId), `phase${phase}`);
}

/**
 * Initialize a feature's directory by copying global canonical artifacts.
 * Called once when a feature transitions from "pending" to "in-progress".
 */
export async function initializeFeature(workspaceRoot, featureId) {
  const featureDir = getFeatureDir(workspaceRoot, featureId);
  const codingAgentDir = path.join(workspaceRoot, '.coding-agent');

  // Create feature directory
  fs.mkdirSync(featureDir, { recursive: true });

  // Copy reference artifacts from global (accumulated docs that include previous features' sections)
  let copied = 0;
  for (const artifact of INIT_COPY_ARTIFACTS) {
    const src = path.join(codingAgentDir, artifact);
    const dst = path.join(featureDir, artifact);
    if (fs.existsSync(src)) {
      await fsp.copyFile(src, dst);
      copied++;
    }
  }

  // List completed features as historical context
  const queue = await loadFeatureQueue(workspaceRoot);
  const completed = queue.features.filter(f => f.status === 'completed');
  if (completed.length > 0) {
    const historyNote = [
      '# Feature History',
      '',
      'Previous features completed (their design docs are in features/{id}/ for reference):',
      ...completed.map(f => `- **${f.name}** (${f.id}): ${f.requirements?.summary || ''}`),
      '',
      'Read actual source code (src/) for current implementation — it includes all previous features.',
    ].join('\n');
    await atomicWriteText(path.join(featureDir, 'FEATURE_HISTORY.md'), historyNote);
  }

  console.log(`  Initialized feature "${featureId}": copied ${copied} global artifacts to ${featureDir}`);
  if (completed.length > 0) console.log(`  ${completed.length} previous features available as history context`);
  return featureDir;
}

/**
 * Generate REQUIREMENTS.md from feature-queue.json requirements field.
 * Written to the feature directory as authoritative input for Phase 0.5/1.
 */
export async function generateRequirements(workspaceRoot, featureId) {
  const queue = await loadFeatureQueue(workspaceRoot);
  const feature = getFeature(queue, featureId);
  const req = feature.requirements;
  if (!req) throw new Error(`Feature "${featureId}" has no requirements defined`);

  const lines = [
    `# Requirements: ${feature.name}`,
    '',
    `> Auto-generated from feature-queue.json for feature "${featureId}"`,
    `> Track: ${feature.track} | Priority: ${feature.priority}`,
    '',
    `## Summary`,
    '',
    req.summary,
    '',
    `## Target Personas`,
    '',
    ...(req.personas || []).map(p => `- ${p}`),
    '',
    `## User Story`,
    '',
    req.userStory || '(not specified)',
    '',
    `## In Scope`,
    '',
    ...(req.scope || []).map(s => `- ${s}`),
    '',
    `## Out of Scope`,
    '',
    ...(req.outOfScope || []).map(s => `- ${s}`),
    '',
    `## Acceptance Criteria`,
    '',
    ...(req.acceptanceCriteria || []).map((c, i) => `${i + 1}. ${c}`),
    '',
  ];

  const featureDir = getFeatureDir(workspaceRoot, featureId);
  fs.mkdirSync(featureDir, { recursive: true });
  const reqPath = path.join(featureDir, 'REQUIREMENTS.md');
  await atomicWriteText(reqPath, lines.join('\n'));
  console.log(`  Generated REQUIREMENTS.md for "${featureId}" at ${reqPath}`);
  return reqPath;
}

/**
 * Promote feature artifacts back to global after Phase 8 ship.
 *
 * Design docs are APPENDED to global with a feature header — gives later features
 * a single document showing the complete accumulated picture.
 * JSON files (test-registry, resources) are MERGED.
 * Code changes are promoted via git commit, not artifact copy.
 */
export async function promoteArtifacts(workspaceRoot, featureId) {
  const queue = await loadFeatureQueue(workspaceRoot);
  const feature = getFeature(queue, featureId);
  const featureDir = getFeatureDir(workspaceRoot, featureId);
  const codingAgentDir = path.join(workspaceRoot, '.coding-agent');
  const date = new Date().toISOString().split('T')[0];
  const header = `\n\n---\n\n## Feature: ${feature.name} (${featureId}, ${date})\n\n`;

  let promoted = 0;
  const promotedFiles = [];

  // APPEND design docs to global with feature header
  for (const artifact of APPEND_ARTIFACTS) {
    const src = path.join(featureDir, artifact);
    const dst = path.join(codingAgentDir, artifact);
    if (!fs.existsSync(src)) continue;

    const featureContent = fs.readFileSync(src, 'utf8');
    if (fs.existsSync(dst)) {
      // Append to existing global doc
      const globalContent = fs.readFileSync(dst, 'utf8');
      await atomicWriteText(dst, globalContent + header + featureContent);
    } else {
      // No global doc yet — create with header
      await atomicWriteText(dst, `# ${artifact.replace('.md', '')}${header}${featureContent}`);
    }
    promoted++;
    promotedFiles.push(artifact);
  }

  // MERGE test registry (append new test entries to array)
  const testRegSrc = path.join(featureDir, 'phase7', 'test-registry.json');
  const testRegDst = path.join(codingAgentDir, 'phase7', 'test-registry.json');
  if (fs.existsSync(testRegSrc)) {
    const featureReg = JSON.parse(fs.readFileSync(testRegSrc, 'utf8'));
    if (fs.existsSync(testRegDst)) {
      const globalReg = JSON.parse(fs.readFileSync(testRegDst, 'utf8'));
      const existingIds = new Set((globalReg.tests || []).map(t => t.id));
      const newTests = (featureReg.tests || []).filter(t => !existingIds.has(t.id));
      globalReg.tests = [...(globalReg.tests || []), ...newTests];
      await atomicWriteJson(testRegDst, globalReg);
      console.log(`  test-registry: +${newTests.length} new tests (total: ${globalReg.tests.length})`);
    } else {
      await atomicWriteJson(testRegDst, featureReg);
    }
    promoted++;
    promotedFiles.push('phase7/test-registry.json');
  }

  // MERGE resources.json (append new resource entries)
  for (const phase of ['phase6', 'phase7']) {
    const resSrc = path.join(featureDir, phase, 'resources.json');
    const resDst = path.join(codingAgentDir, phase, 'resources.json');
    if (!fs.existsSync(resSrc)) continue;
    const featureRes = JSON.parse(fs.readFileSync(resSrc, 'utf8'));
    if (fs.existsSync(resDst)) {
      const globalRes = JSON.parse(fs.readFileSync(resDst, 'utf8'));
      const existingNames = new Set((globalRes.resources || []).map(r => r.name));
      const newResources = (featureRes.resources || []).filter(r => !existingNames.has(r.name));
      globalRes.resources = [...(globalRes.resources || []), ...newResources];
      await atomicWriteJson(resDst, globalRes);
    } else {
      await atomicWriteJson(resDst, featureRes);
    }
    promoted++;
    promotedFiles.push(`${phase}/resources.json`);
  }

  console.log(`  Promoted ${promoted} artifacts: ${promotedFiles.join(', ')}`);
  console.log(`  Feature snapshot preserved in features/${featureId}/`);
  return promoted;
}

/**
 * Print feature queue status to console.
 */
export function printQueueStatus(queue) {
  console.log('\nFeature Queue:');
  console.log('══════════════════════════════════════');
  for (const f of queue.features) {
    const status = f.status === 'completed' ? '✅' :
                   f.status === 'in-progress' ? '▶' :
                   f.status === 'abandoned' ? '❌' : '⏸';
    const phases = f.phases ? Object.entries(f.phases).map(([k, v]) => `P${k}:${v}`).join(' ') : '';
    console.log(`  ${status} ${f.priority}. ${f.name.padEnd(30)} [${f.status}] ${phases}`);
  }
  console.log('══════════════════════════════════════\n');
}
