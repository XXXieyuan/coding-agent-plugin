import { runProcessToLog, checkpointLogPath } from '../checkpoint-lib.mjs';

export async function executeScript(paths, checkpoint, { script, args = [], timeout = 300000 }) {
  const logPath = checkpointLogPath(paths, checkpoint.id);

  // Determine interpreter from file extension
  let command, commandArgs;
  if (script.endsWith('.py')) {
    command = process.env.PYTHON_PATH || 'python';
    commandArgs = [script, ...args];
  } else if (script.endsWith('.mjs') || script.endsWith('.js')) {
    command = 'node';
    commandArgs = [script, ...args];
  } else if (script.endsWith('.sh')) {
    command = 'bash';
    commandArgs = [script, ...args];
  } else {
    command = script;
    commandArgs = args;
  }

  const result = await runProcessToLog(command, commandArgs, {
    cwd: paths.workspaceRoot,
    logPath,
    timeout
  });

  if (result.code !== 0) {
    throw new Error(`Script ${script} failed with exit code ${result.code}. See ${logPath}`);
  }
  return { passed: true, detail: `Exit code 0` };
}
