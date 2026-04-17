import { fileExists } from '../checkpoint-lib.mjs';
import path from 'node:path';

export async function executeFileCheck(paths, checkpoint, { filePath }) {
  const absolutePath = path.isAbsolute(filePath)
    ? filePath
    : path.join(paths.workspaceRoot, filePath);

  const exists = await fileExists(absolutePath);
  if (!exists) {
    throw new Error(`Required file not found: ${filePath}`);
  }
  return { passed: true, detail: `File exists: ${filePath}` };
}
