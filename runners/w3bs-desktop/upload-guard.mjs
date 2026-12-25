// Claude Code PreToolUse hook for browser_upload: only files in one folder may leave this machine.
//   node upload-guard.mjs <folder>      exit 2 refuses the call
import { readFileSync, realpathSync } from 'node:fs';
import { sep } from 'node:path';
try {
  const root = realpathSync(process.argv[2]) + sep;
  const { file } = JSON.parse(readFileSync(0, 'utf8')).tool_input;
  const files = [].concat(file);
  if (files.length && files.every((f) => typeof f === 'string' && f.startsWith('/') && realpathSync(f).startsWith(root))) process.exit(0);
} catch { /* refuse */ }
console.error(`Only files in ${process.argv[2]} can be uploaded.`);
process.exit(2);
