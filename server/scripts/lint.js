/**
 * Zero-dependency syntax & hygiene check across all frontend and backend JS files.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const TARGETS = [
  path.join(ROOT, 'js'),
  path.join(ROOT, 'server', 'src'),
  path.join(ROOT, 'server', 'test'),
  path.join(ROOT, 'server', 'scripts')
];

function collectJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJs(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const files = TARGETS.flatMap((d) => collectJs(d));
let failures = 0;

for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    failures++;
    console.error(`[lint] syntax error in ${path.relative(ROOT, file)}:`);
    console.error(err.stderr ? err.stderr.toString() : err.message);
  }

  const src = fs.readFileSync(file, 'utf8');
  if (/^\s*debugger\s*;?\s*$/m.test(src)) {
    failures++;
    console.error(`[lint] unexpected "debugger" statement in ${path.relative(ROOT, file)}`);
  }
}

if (failures > 0) {
  console.error(`[lint] failed with ${failures} issue(s).`);
  process.exit(1);
}
console.log(`[lint] checked ${files.length} JS files: all clean.`);
