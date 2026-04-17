import path from 'node:path';
import { readJson, readText, fileExists, runProcessToLog, checkpointLogPath,
         checkpointResultDir, materializeRunPath, resolveTemplatePlaceholders,
         atomicWriteText } from '../checkpoint-lib.mjs';

/**
 * Build a structured prompt for a checkpoint from prompts.json spec.
 */
export function buildAgentPrompt({ checkpoint, promptSpecs, runId,
  authoritativeInputs, outputFiles, contextLines }) {

  const spec = promptSpecs.instructions?.[checkpoint.instructionKey];
  if (!spec) throw new Error(`Missing prompt spec for ${checkpoint.instructionKey}`);

  const pageEntry = checkpoint.metadata?.page;
  const replacements = {
    pageId: pageEntry?.id ?? "page-id",
    pageTitle: pageEntry?.title ?? "Page",
    pageAspectRatio: pageEntry?.aspectRatio ?? "16:9",
    latestDraftPath: contextLines?.latestDraftPath ?? "<missing-draft>",
  };

  const lines = [];
  lines.push(`You are executing checkpoint ${checkpoint.id} (${checkpoint.name}).`);
  lines.push(`Role: ${checkpoint.role}. Kind: ${checkpoint.kind}.`);
  lines.push('');

  // Global rules
  if (promptSpecs.globalRules?.length) {
    lines.push('Global rules:');
    promptSpecs.globalRules.forEach(r => lines.push(`- ${r}`));
    lines.push('');
  }

  // Kind rules
  const kindRules = promptSpecs.kindRules?.[checkpoint.kind];
  if (kindRules?.length) {
    lines.push(`Rules for ${checkpoint.kind} checkpoints:`);
    kindRules.forEach(r => lines.push(`- ${r}`));
    lines.push('');
  }

  // Authoritative inputs
  if (authoritativeInputs.length) {
    lines.push('Authoritative inputs (read these files):');
    authoritativeInputs.forEach(i => lines.push(`- ${i}`));
    // Add draft image path for review/revise checkpoints
    if (contextLines?.latestDraftPath && (checkpoint.kind === 'review' || checkpoint.kind === 'revise')) {
      lines.push(`- ${contextLines.latestDraftPath} (mockup image to review — use the Read tool to view it)`);
    }
    lines.push('');
  }

  // Output files
  if (outputFiles.length) {
    lines.push('Declared output files (write ONLY these):');
    outputFiles.forEach(o => lines.push(`- ${o}`));
    // Add amendments file path for draft/revise checkpoints
    if (contextLines?.amendmentsPath) {
      lines.push(`- ${contextLines.amendmentsPath} (OPTIONAL: only write this if you discover API needs not in INTERFACE_CONTRACT.md)`);
    }
    lines.push('');
  }

  // Goal
  lines.push(`Goal: ${spec.goal}`);
  lines.push('');

  // Task body
  if (spec.taskBody?.length) {
    lines.push('Task:');
    spec.taskBody.forEach(t => lines.push(`- ${resolveTemplatePlaceholders(t, replacements)}`));
    lines.push('');
  }

  // Required sections (for draft-design)
  if (spec.requiredSections?.length) {
    lines.push('Required sections:');
    spec.requiredSections.forEach(s => {
      const cover = s.mustCover?.join(', ') ?? '';
      lines.push(`- ${s.title}: cover ${cover}`);
    });
    lines.push('');
  }

  // Checklist (for reviews)
  if (spec.checklist?.length) {
    lines.push('Checklist:');
    spec.checklist.forEach(c => lines.push(`- ${c}`));
    lines.push('');
  }

  // Verdict rules (for reviews)
  if (spec.verdictRules) {
    lines.push('Verdict rules:');
    for (const [verdict, rules] of Object.entries(spec.verdictRules)) {
      rules.forEach(r => lines.push(`- ${verdict}: ${r}`));
    }
    lines.push('');
  }

  // Preservation rules (for revise)
  if (spec.preservationRules?.length) {
    lines.push('Preservation rules:');
    spec.preservationRules.forEach(r => lines.push(`- ${r}`));
    lines.push('');
  }

  // Prompt recipe (for generate-mockup)
  if (spec.promptRecipe?.length) {
    lines.push('Include in your prompt:');
    spec.promptRecipe.forEach(r => lines.push(`- ${r}`));
    lines.push('');
  }

  // Anti-goals
  if (spec.antiGoals?.length) {
    lines.push('Anti-goals (do NOT do these):');
    spec.antiGoals.forEach(a => lines.push(`- ${a}`));
    lines.push('');
  }

  // Output contract
  if (spec.outputContract?.length) {
    lines.push('Output contract:');
    spec.outputContract.forEach(c => lines.push(`- ${resolveTemplatePlaceholders(c, replacements)}`));
    lines.push('');
  }

  // Output example
  if (spec.outputExample) {
    const rendered = resolveTemplatePlaceholders(spec.outputExample, replacements);
    lines.push('Output example:');
    lines.push('```json');
    lines.push(JSON.stringify(rendered, null, 2));
    lines.push('```');
  }

  return lines.join('\n');
}

/**
 * Execute a checkpoint by spawning claude --print.
 * Pipes prompt via stdin to avoid shell arg truncation on Windows.
 */
export async function executeAgent(paths, checkpoint, prompt) {
  const logPath = checkpointLogPath(paths, checkpoint.id);

  // Save prompt for debugging
  const promptFile = path.join(path.dirname(logPath), `${checkpoint.id}.prompt.txt`);
  await atomicWriteText(promptFile, prompt);

  // Pipe prompt via stdin — CLI args get truncated on Windows with shell:true
  const result = await runProcessToLog(
    'claude',
    ['--print', '--dangerously-skip-permissions'],
    {
      cwd: paths.workspaceRoot,
      logPath,
      timeout: 0,  // no timeout — agent checkpoints run until completion
      stdinData: prompt,
    }
  );
  if (result.code !== 0) {
    const output = (result.stdout || '') + (result.stderr || '');
    // Detect rate limit / quota exhaustion — retryable, not a hard failure
    if (output.includes('out of extra usage') || output.includes('out of usage') ||
        output.includes('rate_limit') || output.includes('429') ||
        output.includes('overloaded')) {
      const err = new Error(`API rate limited for ${checkpoint.id}. Wait and resume.`);
      err.retryable = true;
      err.code = 'RATE_LIMITED';
      throw err;
    }
    throw new Error(`Agent failed for ${checkpoint.id}. See ${logPath}`);
  }
  return result;
}

/**
 * Lightweight probe to check if Claude API quota is available.
 * Sends a tiny prompt and checks for usage/rate limit errors.
 * @returns {{ available: boolean, reason?: string }}
 */
export async function checkUsageAvailable(workspaceRoot) {
  try {
    const os = await import('node:os');
    const logPath = path.join(os.default.tmpdir(), 'claude-usage-probe.log');
    const result = await runProcessToLog('claude',
      ['--print', '--dangerously-skip-permissions', '--max-turns', '1'],
      { cwd: workspaceRoot, stdinData: 'Reply with only the word "ok"', timeout: 30000, logPath }
    );
    const output = (result.stdout || '') + (result.stderr || '');
    if (output.includes('out of') || output.includes('usage') ||
        output.includes('rate_limit') || output.includes('429')) {
      return { available: false, reason: output.trim().substring(0, 200) };
    }
    if (result.code !== 0) {
      return { available: false, reason: `Probe exit code ${result.code}` };
    }
    return { available: true };
  } catch (err) {
    return { available: false, reason: err.message?.substring(0, 200) || 'Probe failed' };
  }
}
