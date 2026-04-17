/**
 * checkpoint-planner.mjs -- Graph builder and validator for the general
 * checkpoint engine.  Builds checkpoint DAGs from registry definitions,
 * validates structural invariants, and supports dynamic expansion.
 */
import { getCheckpoint, materializeRunPath } from './checkpoint-lib.mjs';

const TERMINAL_STATES = new Set([
  '__BLOCKED__', '__COMPLETE__', '__ABORTED__', '__EXPANDED_FIRST_PAGE__', '__EXPANDED_FIRST_BATCH__',
]);

/** Create a full checkpoint object from a backbone/subgraph entry. */
function createCheckpoint(
  { id, kind, name, role, executor, instructionKey, authoritativeInputs,
    outputFiles, allowedWritePaths, publishTargets, transitions,
    retryBudget, metadata },
  registry,
) {
  return {
    id, phase: registry.phase, kind, name, role, executor,
    instructionKey:      instructionKey      ?? null,
    authoritativeInputs: authoritativeInputs ?? [],
    outputFiles:         outputFiles         ?? [],
    allowedWritePaths:   allowedWritePaths   ?? outputFiles ?? [],
    publishTargets:      publishTargets      ?? [],
    transitions:         transitions         ?? {},
    retryBudget:         retryBudget         ?? 0,
    metadata:            metadata            ?? {},
  };
}

/**
 * Build the initial backbone checkpoint graph from a registry definition.
 * @param {object} opts
 * @param {string} opts.phase    - Phase identifier (e.g. "P3").
 * @param {string} opts.runId    - Unique run identifier.
 * @param {string} opts.runMode  - Execution mode ("full", "resume", etc.).
 * @param {object} opts.registry - Loaded registry JSON.
 * @returns {object} The backbone checkpoint graph.
 */
export function buildBackboneGraph({ phase, runId, runMode, registry }) {
  return {
    version: 1, phase: registry.phase, name: registry.name,
    runId, runMode,
    startCheckpointId: registry.backbone[0].id,
    expanded: false, pageOrder: [],
    checkpoints: registry.backbone.map(e => createCheckpoint(e, registry)),
  };
}

/**
 * Expand the backbone graph by stamping out per-page subgraphs and
 * appending holistic review checkpoints.  Called after the expansion
 * trigger checkpoint (e.g. P3.E1).
 * @param {object} opts
 * @param {object} opts.graph     - Current backbone graph (mutated in place).
 * @param {object} opts.pagesDoc  - Validated pages document ({pages: [...]}).
 * @param {object} opts.registry  - Full registry with pageSubgraph/holistic.
 * @returns {object} The mutated, expanded graph.
 */
export function expandGraph({ graph, pagesDoc, registry }) {
  const pages = pagesDoc.pages;
  const pageIds = pages.map(p => p.id);
  const H1 = 'P3.H1', H2 = 'P3.H2';

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const pid = page.id;
    const nextTarget = i < pages.length - 1 ? `P3.${pages[i + 1].id}.1` : H1;
    const draftPath = `runs/<run_id>/results/P3.${pid}.1/image_request.json`;
    const sg = registry.pageSubgraph;

    graph.checkpoints.push(
      createCheckpoint({
        id: `P3.${pid}.1`, kind: sg.generate.kind,
        name: `${sg.generate.name}: ${page.title}`,
        role: sg.generate.role, executor: sg.generate.executor,
        instructionKey: sg.generate.instructionKey,
        authoritativeInputs: ['DESIGN.md', 'runs/<run_id>/results/P3.4/pages.json'],
        outputFiles: [`runs/<run_id>/results/P3.${pid}.1/image_request.json`],
        transitions: { success: `P3.${pid}.2` }, metadata: { page },
      }, registry),
      createCheckpoint({
        id: `P3.${pid}.2`, kind: sg.review.kind,
        name: `${sg.review.name}: ${page.title}`,
        role: sg.review.role, executor: sg.review.executor,
        instructionKey: sg.review.instructionKey,
        authoritativeInputs: ['DESIGN.md', draftPath],
        outputFiles: [
          `runs/<run_id>/results/P3.${pid}.2/verdict.json`,
          `runs/<run_id>/results/P3.${pid}.2/debate_section.md`,
        ],
        transitions: {
          approved: `P3.${pid}.4`, revision: `P3.${pid}.3`, blocked: '__BLOCKED__',
        },
        retryBudget: registry.retryBudgets?.pageReview ?? 3,
        metadata: { page },
      }, registry),
      createCheckpoint({
        id: `P3.${pid}.3`, kind: sg.revise.kind,
        name: `${sg.revise.name}: ${page.title}`,
        executor: sg.revise.executor, instructionKey: sg.revise.instructionKey,
        transitions: { success: `P3.${pid}.2` }, metadata: { page },
      }, registry),
      createCheckpoint({
        id: `P3.${pid}.4`, kind: sg.publish.kind,
        name: `${sg.publish.name}: ${page.title}`,
        executor: 'runner',
        transitions: { success: nextTarget }, metadata: { page },
      }, registry),
    );
  }

  // Holistic checkpoints
  graph.checkpoints.push(
    createCheckpoint({
      id: H1, kind: registry.holistic.review.kind,
      name: registry.holistic.review.name,
      role: registry.holistic.review.role, executor: registry.holistic.review.executor,
      instructionKey: registry.holistic.review.instructionKey,
      outputFiles: [`runs/<run_id>/results/${H1}/verdict.json`],
      transitions: { approved: '__COMPLETE__', revision: H2, blocked: '__BLOCKED__' },
      retryBudget: registry.retryBudgets?.holisticReview ?? 2, metadata: {},
    }, registry),
    createCheckpoint({
      id: H2, kind: registry.holistic.verify?.kind ?? 'verify',
      name: registry.holistic.verify?.name ?? 'Holistic rework router',
      executor: 'runner', outputFiles: [],
      transitions: Object.fromEntries(pageIds.map(pid => [pid, `P3.${pid}.3`])),
      metadata: {},
    }, registry),
  );

  // Rewire __EXPANDED_FIRST_PAGE__ placeholder
  const firstPage = `P3.${pageIds[0]}.1`;
  for (const cp of graph.checkpoints) {
    for (const [key, target] of Object.entries(cp.transitions)) {
      if (target === '__EXPANDED_FIRST_PAGE__') cp.transitions[key] = firstPage;
    }
  }

  graph.expanded = true;
  graph.pageOrder = pageIds;
  return graph;
}

/**
 * Validate the structural integrity of a checkpoint graph.
 * Checks: (1) unique IDs, (2) valid transition targets, (3) startCheckpointId
 * exists, (4) forward reachability from start, (5) reverse reachability to a
 * terminal, (6) review checkpoints have verdict.json, (7) review checkpoints
 * have approved/revision/blocked transitions.
 * @param {object} graph    - The checkpoint graph to validate.
 * @param {object} registry - The source registry (for kind metadata).
 * @throws {Error} On the first validation failure encountered.
 */
export function validateGraph(graph, registry) {
  const cpMap = new Map();
  for (const cp of graph.checkpoints) {
    if (cpMap.has(cp.id)) throw new Error(`Duplicate checkpoint ID: "${cp.id}"`);
    cpMap.set(cp.id, cp);
  }

  for (const cp of graph.checkpoints) {
    for (const [label, target] of Object.entries(cp.transitions)) {
      if (!cpMap.has(target) && !TERMINAL_STATES.has(target)) {
        throw new Error(
          `Checkpoint "${cp.id}" transition "${label}" targets unknown "${target}"`,
        );
      }
    }
  }

  if (!cpMap.has(graph.startCheckpointId)) {
    throw new Error(
      `startCheckpointId "${graph.startCheckpointId}" does not exist in the graph`,
    );
  }

  // Forward BFS: all checkpoints reachable from start
  const reachable = new Set();
  const fwd = [graph.startCheckpointId];
  while (fwd.length) {
    const id = fwd.shift();
    if (reachable.has(id)) continue;
    reachable.add(id);
    const cp = cpMap.get(id);
    if (!cp) continue;
    for (const t of Object.values(cp.transitions)) {
      if (cpMap.has(t) && !reachable.has(t)) fwd.push(t);
    }
  }
  for (const cp of graph.checkpoints) {
    if (!reachable.has(cp.id)) {
      // Skip reachability check for checkpoints that will be connected after expansion
      // (e.g., P6.DONE is connected by the last batch's review checkpoint after read-batches expands)
      if (!graph.expanded && (cp.id.endsWith('.DONE') || cp.name === 'publish-results' || cp.name === 'publish-review')) continue;
      throw new Error(`Checkpoint "${cp.id}" is unreachable from start`);
    }
  }

  // Reverse BFS: all checkpoints can reach a terminal
  const reachesTerminal = new Set();
  for (const cp of graph.checkpoints) {
    for (const t of Object.values(cp.transitions)) {
      if (TERMINAL_STATES.has(t)) { reachesTerminal.add(cp.id); break; }
    }
  }
  const reverseAdj = new Map();
  for (const cp of graph.checkpoints) {
    for (const t of Object.values(cp.transitions)) {
      if (cpMap.has(t)) {
        if (!reverseAdj.has(t)) reverseAdj.set(t, new Set());
        reverseAdj.get(t).add(cp.id);
      }
    }
  }
  const rev = [...reachesTerminal];
  while (rev.length) {
    const id = rev.shift();
    const parents = reverseAdj.get(id);
    if (!parents) continue;
    for (const p of parents) {
      if (!reachesTerminal.has(p)) { reachesTerminal.add(p); rev.push(p); }
    }
  }
  for (const cp of graph.checkpoints) {
    if (!reachesTerminal.has(cp.id)) {
      throw new Error(`Checkpoint "${cp.id}" has no path to a terminal state`);
    }
  }

  // Review-specific invariants
  for (const cp of graph.checkpoints) {
    if (cp.kind !== 'review') continue;
    if (!cp.outputFiles.some(f => f.endsWith('verdict.json'))) {
      throw new Error(`Review checkpoint "${cp.id}" must include verdict.json in outputFiles`);
    }
    for (const req of ['approved', 'revision', 'blocked']) {
      if (!(req in cp.transitions)) {
        throw new Error(`Review checkpoint "${cp.id}" missing required transition "${req}"`);
      }
    }
  }
}

/**
 * Validate a pages document (pages.json) against registry schema rules.
 * Checks: (1) non-empty pages array, (2) required keys, (3) kebab-case ids
 * with no duplicates, (4) filename matches id.png, (5) aspectRatio pattern,
 * (6) no path traversal in filename.
 * @param {object} registry  - Registry containing pagesSchema rules.
 * @param {object} pagesDoc  - The pages document to validate.
 * @throws {Error} On the first validation failure encountered.
 */
export function validatePagesDocument(registry, pagesDoc) {
  const schema = registry.pagesSchema || {};
  if (!pagesDoc || !Array.isArray(pagesDoc.pages) || pagesDoc.pages.length === 0) {
    throw new Error('Pages document must have a non-empty "pages" array');
  }

  const requiredKeys = schema.requiredPageKeys || ['id', 'title', 'filename', 'aspectRatio'];
  const mustMatchId  = schema.filenameMustMatchIdPng !== false;
  const ratioRe = schema.aspectRatioPattern ? new RegExp(schema.aspectRatioPattern) : /^\d+:\d+$/;
  const kebabRe = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  const seenIds = new Set();

  for (const page of pagesDoc.pages) {
    for (const key of requiredKeys) {
      if (!(key in page)) {
        throw new Error(`Page is missing required key "${key}": ${JSON.stringify(page)}`);
      }
    }
    if (!kebabRe.test(page.id)) {
      throw new Error(`Page id "${page.id}" is not lowercase kebab-case`);
    }
    if (seenIds.has(page.id)) throw new Error(`Duplicate page id: "${page.id}"`);
    seenIds.add(page.id);

    if (mustMatchId && page.filename !== `${page.id}.png`) {
      throw new Error(
        `Page "${page.id}" filename "${page.filename}" does not match expected "${page.id}.png"`,
      );
    }
    if (page.aspectRatio !== undefined && !ratioRe.test(page.aspectRatio)) {
      throw new Error(`Page "${page.id}" aspectRatio "${page.aspectRatio}" does not match pattern`);
    }
    if (page.filename && (page.filename.includes('..') || page.filename.includes('/'))) {
      throw new Error(`Page "${page.id}" filename "${page.filename}" contains path traversal`);
    }
  }
}
