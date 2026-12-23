'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'corresponding-source', 'bilibili');
const tsc = path.join(source, 'node_modules', 'typescript', 'lib', 'tsc.js');
const baselineFile = 'vendor/bilibili-upstream.js';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const read = (dir, name) => fs.readFileSync(path.join(dir, name));

function run(file, args, options) {
  execFileSync(file, args, { stdio: 'inherit', ...options });
}

assert.ok(fs.existsSync(tsc), 'Install rebuild tools: npm --prefix corresponding-source/bilibili ci --include=dev');
assert.equal(require(path.join(source, 'node_modules', 'typescript', 'package.json')).version, '4.9.4');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'musicfree-rebuild-'));
try {
  const compiled = path.join(scratch, 'compiled');
  run(process.execPath, [tsc, '--project', path.join(source, 'tsconfig.json'), '--outDir', compiled]);
  const emitted = read(compiled, 'bilibili/index.js');
  assert.ok(emitted.equals(read(root, baselineFile)), 'Compiled upstream differs from the vendor baseline');
  console.log(`TypeScript 4.9.4 → vendor byte-identical: ${sha256(emitted)}`);

  run('git', ['-c', 'core.autocrlf=false', 'apply', '--whitespace=error',
    path.join(source, 'patches', '0001-inject-scoped-axios.patch')], { cwd: compiled });
  const patched = read(compiled, 'bilibili/index.js');
  assert.ok(!patched.equals(emitted), 'Patch did not change emitted code');

  // Use the fresh compiler output, not the checked-in vendor file, as the build input.
  const rebuilt = path.join(scratch, 'rebuild');
  for (const name of ['package.json', 'LICENSES/MIT.txt', 'scripts/build.js',
    'src/index.js', 'src/lyric-core.js', 'src/bili-sync-addon.js', baselineFile]) {
    const target = path.join(rebuilt, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, name === baselineFile ? emitted : read(root, name));
  }
  run(process.execPath, [path.join(rebuilt, 'scripts', 'build.js')], {
    cwd: rebuilt,
    env: { ...process.env, NODE_PATH: path.join(root, 'node_modules'), MUSICFREE_ARCHIVE_DIR: '' },
  });
  const bundle = read(rebuilt, 'dist/bilibili-sync.js');
  const scopedSection = Buffer.concat([
    Buffer.from('const exports = module.exports;\n'), patched,
    Buffer.from('\nasync function getMeasuredSource(musicItem, quality) {'),
  ]);
  assert.ok(bundle.includes(scopedSection),
    `Documented patch does not match the assembled upstream section (patch output SHA-256: ${sha256(patched)})`);

  for (const name of ['smart-lyric.js', 'bilibili-sync.js', 'plugins.json']) {
    const file = `dist/${name}`;
    const output = read(rebuilt, file);
    assert.ok(output.equals(read(root, file)), `Source rebuild differs from ${file}`);
  }
  console.log('The documented patch matches the bundle; all three rebuilt outputs are byte-identical to dist.');
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
