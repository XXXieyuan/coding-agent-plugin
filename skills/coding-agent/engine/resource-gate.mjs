/**
 * resource-gate.mjs — Pre-execution dependency validation.
 *
 * Validates all external resources (credentials, cloud endpoints, runtimes,
 * filesystem, dependencies) before a phase starts. Blocks execution if any
 * required resource is missing or invalid.
 *
 * Generic engine module — project-specific resources are declared in
 * {phaseDir}/resources.json manifests.
 */

import path from 'node:path';
import fs from 'node:fs';
import { runProcessToLog, fileExists, readJson, readText } from './checkpoint-lib.mjs';

// ── Minimal .env loader (no external dependency) ───────────────────────────

function loadEnvFile(envFilePath) {
  if (!fs.existsSync(envFilePath)) return;
  const content = fs.readFileSync(envFilePath, 'utf8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx < 1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    // Strip surrounding quotes
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

// ── Validation runners ─────────────────────────────────────────────────────

function checkExists(resource) {
  if (resource.envVar) {
    const val = process.env[resource.envVar];
    if (!val || val.trim().length === 0) {
      return { pass: false, detail: `env var ${resource.envVar} is not set` };
    }
    return { pass: true, detail: val.length > 20 ? val.substring(0, 20) + '...' : val };
  }
  if (resource.path) {
    if (fs.existsSync(resource.path)) {
      return { pass: true, detail: `${resource.path} exists` };
    }
    return { pass: false, detail: `${resource.path} not found` };
  }
  return { pass: true, detail: 'no exists check defined' };
}

function checkFormat(resource) {
  if (!resource.validate?.format) return { pass: true, detail: 'no format check' };
  const val = resource.envVar ? process.env[resource.envVar] : '';
  if (!val) return { pass: false, detail: 'value empty, cannot check format' };
  const regex = new RegExp(resource.validate.format);
  if (regex.test(val)) {
    return { pass: true, detail: 'format ok' };
  }
  return { pass: false, detail: `does not match ${resource.validate.format}` };
}

async function checkProbe(resource, workspaceRoot) {
  const probe = resource.validate?.probe;
  if (!probe) return { pass: true, detail: 'no probe' };

  const tmpLog = path.join(workspaceRoot, '.coding-agent', '.resource-gate-probe.log');
  try {
    const result = await runProcessToLog(probe.command, probe.args || [], {
      cwd: workspaceRoot,
      logPath: tmpLog,
      timeout: probe.timeout || 15000,
    });
    const output = ((result.stdout || '') + (result.stderr || '')).trim();

    // Check success pattern against any line of stdout (ignoring noise from dotenv etc.)
    const stdout = (result.stdout || '').trim();
    const allOutput = output;
    if (probe.successPattern) {
      const regex = new RegExp(probe.successPattern, 'm');
      const matchTarget = stdout || allOutput;
      if (regex.test(matchTarget)) {
        // Pattern matched — treat as success even if exit code is non-zero (Windows UV assertion bugs)
        const matchLine = matchTarget.split('\n').find(l => regex.test(l)) || matchTarget.substring(0, 100);
        return { pass: true, detail: matchLine.trim() };
      }
      if (result.code !== 0) {
        return { pass: false, detail: allOutput.substring(0, 200) || `exit code ${result.code}` };
      }
      return { pass: false, detail: `output does not match ${probe.successPattern}` };
    }
    if (result.code !== 0) {
      return { pass: false, detail: allOutput.substring(0, 200) || `exit code ${result.code}` };
    }
    return { pass: true, detail: stdout.substring(0, 100) || 'ok' };
  } catch (err) {
    return { pass: false, detail: err.message?.substring(0, 200) || 'probe error' };
  } finally {
    try { fs.unlinkSync(tmpLog); } catch { /* ignore */ }
  }
}

// ── Main gate function ─────────────────────────────────────────────────────

/**
 * Run the resource gate for a phase.
 * @param {{ workspaceRoot: string, phaseDir: string, registry: object }} opts
 * @returns {{ passed: boolean, results: object[], summary: object }}
 */
export async function runResourceGate({ workspaceRoot, phaseDir, registry }) {
  const gateConfig = registry.resourceGate;
  if (!gateConfig || !gateConfig.enabled) {
    return { passed: true, results: [], summary: { total: 0, passed: 0, failed: 0, warned: 0 } };
  }

  // Load .env
  if (gateConfig.envFile) {
    const envPath = path.join(workspaceRoot, gateConfig.envFile);
    loadEnvFile(envPath);
  }

  // Load manifest
  const manifestPath = path.join(phaseDir, gateConfig.manifestPath || 'resources.json');
  if (!fs.existsSync(manifestPath)) {
    console.log(`  Resource gate: no manifest at ${manifestPath}, skipping.`);
    return { passed: true, results: [], summary: { total: 0, passed: 0, failed: 0, warned: 0 } };
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const resources = manifest.resources || [];

  // Group by category
  const categories = {};
  for (const r of resources) {
    const cat = r.category || 'other';
    if (!categories[cat]) categories[cat] = [];
    categories[cat].push(r);
  }

  // Run checks
  const results = [];
  const categoryOrder = ['credential', 'cloud', 'runtime', 'network', 'filesystem', 'dependency'];

  console.log(`\nResource Gate — Phase ${registry.phase} (${registry.name})`);
  console.log('══════════════════════════════════════\n');

  for (const cat of categoryOrder) {
    const group = categories[cat];
    if (!group || group.length === 0) continue;

    const label = cat.charAt(0).toUpperCase() + cat.slice(1) + (cat.endsWith('y') ? '' : 's');
    console.log(`${label}:`);

    for (const resource of group) {
      const result = { name: resource.name, category: cat, required: resource.required !== false, status: 'pass', detail: '' };

      // Tier 1: exists
      if (resource.validate?.exists !== false) {
        const check = checkExists(resource);
        if (!check.pass) {
          result.status = resource.required !== false ? 'fail' : 'warn';
          result.detail = check.detail;
          if (resource.default) result.detail += ` (using default: ${resource.default})`;
          results.push(result);
          const tag = result.status === 'fail' ? 'FAIL' : 'WARN';
          console.log(`  [${tag}] ${resource.name.padEnd(24)} — ${result.detail}`);
          continue;
        }
      }

      // Tier 2: format
      if (resource.validate?.format) {
        const check = checkFormat(resource);
        if (!check.pass) {
          result.status = resource.required !== false ? 'fail' : 'warn';
          result.detail = check.detail;
          results.push(result);
          const tag = result.status === 'fail' ? 'FAIL' : 'WARN';
          console.log(`  [${tag}] ${resource.name.padEnd(24)} — ${result.detail}`);
          continue;
        }
      }

      // Tier 3: probe
      if (resource.validate?.probe) {
        const check = await checkProbe(resource, workspaceRoot);
        if (!check.pass) {
          result.status = resource.required !== false ? 'fail' : 'warn';
          result.detail = check.detail;
          results.push(result);
          const tag = result.status === 'fail' ? 'FAIL' : 'WARN';
          console.log(`  [${tag}] ${resource.name.padEnd(24)} — ${result.detail}`);
          continue;
        }
        result.detail = check.detail;
      } else {
        result.detail = 'ok';
      }

      result.status = 'pass';
      results.push(result);
      console.log(`  [PASS] ${resource.name.padEnd(24)} — ${result.detail}`);
    }
    console.log('');
  }

  // Summary
  const passed = results.filter(r => r.status === 'pass').length;
  const failed = results.filter(r => r.status === 'fail').length;
  const warned = results.filter(r => r.status === 'warn').length;
  const summary = { total: results.length, passed, failed, warned };

  console.log('══════════════════════════════════════');
  console.log(`Result: ${passed} passed, ${warned} warnings, ${failed} failed`);

  if (failed > 0) {
    console.log('\nFAILED (must fix):');
    for (const r of results.filter(r => r.status === 'fail')) {
      const resource = resources.find(res => res.name === r.name);
      console.log(`  ${r.name.padEnd(24)} — ${resource?.remediation || r.detail}`);
      if (resource?.requiredFor?.length) {
        console.log(`    Blocks tasks: ${resource.requiredFor.join(', ')}`);
      }
    }
    console.log(`\nResource gate FAILED. Fix the issues above before starting Phase ${registry.phase}.`);
  } else {
    console.log(`Ready to start Phase ${registry.phase}.`);
  }
  console.log('');

  return { passed: failed === 0, results, summary };
}
