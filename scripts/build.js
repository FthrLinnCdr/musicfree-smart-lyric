'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const smartDeps = ['axios', 'cheerio'];
const biliDeps = [...smartDeps, 'crypto-js', 'dayjs', 'he'];
const legacyMethods = ['search', 'getMediaSource', 'getAlbumInfo', 'getArtistWorks', 'getTopLists',
  'getTopListDetail', 'importMusicSheet', 'getMusicComments'];
const baselineHash = '3e49093f80d553d96439745891812c848388a32ae7dca346c1c3282748783be1';
const SMART_URL = 'https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/smart-lyric.js';
const BILI_URL = 'https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/bilibili-sync.js';
const archive = (process.env.MUSICFREE_ARCHIVE_DIR || '').trim();
const REPOSITORY = 'https://github.com/FthrLinnCdr/musicfree-smart-lyric';

function read(name) {
  return fs.readFileSync(path.join(root, name), 'utf8');
}

function licenseComment(text) {
  assert.ok(!text.includes('*/'), 'Invalid distribution license notice');
  return `/*!\n${text.trimEnd().split('\n').map(line => line ? ` * ${line}` : ' *').join('\n')}\n */\n`;
}

function replaceOnce(source, from, to) {
  assert.equal(source.split(from).length, 2, `Upstream/entry structure changed: ${from}`);
  return source.replace(from, () => to);
}

function inline(source, variable) {
  return `const ${variable} = (function (module) {\n${source}\nreturn module.exports;\n})({ exports: {} });\n`;
}

function audit(source, filename, dependencies) {
  const imports = [...source.matchAll(/\brequire\s*\(\s*(['"])([\w-]+)\1\s*\)/g)].map(match => match[2]);
  assert.deepEqual([...new Set(imports)].sort(), dependencies, `${filename}: unexpected imports`);
  assert.equal((source.match(/\brequire\b/g) || []).length, imports.length, `${filename}: unexpected require usage`);
  assert.doesNotMatch(source, /\b(?:Buffer|atob|TextDecoder|process|__dirname|__filename|import|eval|Function)\b|\bnode:/,
    `${filename}: forbidden runtime dependency or global`);
  const moduleShim = { exports: {} };
  const context = vm.createContext({
    module: moduleShim, exports: moduleShim.exports,
    Buffer: undefined, atob: undefined, TextDecoder: undefined, process: undefined,
    require(name) {
      assert.ok(dependencies.includes(name), `${filename}: unexpected dependency ${name}`);
      return require(name);
    },
  }, { codeGeneration: { strings: false, wasm: false } });
  new vm.Script(source, { filename }).runInContext(context, { timeout: 1000 });
  return moduleShim.exports;
}

const core = read('src/lyric-core.js');
const index = read('src/index.js');
const addon = read('src/bili-sync-addon.js');
const upstreamBytes = fs.readFileSync(path.join(root, 'vendor/bilibili-upstream.js'));
assert.equal(createHash('sha256').update(upstreamBytes).digest('hex'), baselineHash,
  'Pinned Bilibili baseline changed; stop before writing artifacts.');
const upstream = upstreamBytes.toString('utf8');
const base = audit(upstream, 'bilibili-upstream.js', biliDeps);
assert.equal(base.platform, 'bilibili');
assert.equal(base.version, '0.3.0');
for (const method of legacyMethods) assert.equal(typeof base[method], 'function', `Upstream ${method} missing`);

const mit = read('LICENSES/MIT.txt');
const smartNotice = licenseComment(`SPDX-License-Identifier: MIT\n\n${mit}`);
const biliNotice = licenseComment(`SPDX-License-Identifier: GPL-3.0-only
Based on MusicFreePlugins Bilibili v0.3.0 by 猫头猫 (maotoumao) and upstream contributors.
Upstream copyright retained. Bilibili Sync modifications: Copyright (c) 2026 FthrLinnCdr.
Modified 2026-12-05 for the v0.3.4-sync distribution: lyric matching, subtitle sync and scoped transport integration.
Modified 2026-12-23 for v0.3.5-sync: optional playback loudness and true peak metadata.
The combined plugin is licensed under GNU GPL version 3, without warranty.
GPL license: ${REPOSITORY}/blob/main/LICENSES/GPL-3.0-only.txt
Corresponding source and build instructions: ${REPOSITORY}/tree/main/corresponding-source/bilibili

MIT notice for the shared lyric core (separately available under MIT):
${mit}`);

const wrappedCore = inline(core, 'lyricCore');
const smart = `${smartNotice}'use strict';\n${wrappedCore}${replaceOnce(index,
  "require('./lyric-core')", 'lyricCore')}`;
const boundedUpstream = replaceOnce(upstream, 'const axios_1 = require("axios");',
  'const axios_1 = scopedAxios || require("axios");');
// Derive the enabled path from the pinned function in the same scope. Keep
// cookie state, CID lookup, quality selection and request headers identical.
const measuredSource = replaceOnce(
  replaceOnce(base.getMediaSource.toString(), 'function getMediaSource(', 'function getMeasuredSource('),
  'return {\n        url: url,\n        headers: _headers,\n    };',
  'return syncAddon.withLoudness({ url: url, headers: _headers }, res.data.volume);');
const bili = `${biliNotice}'use strict';\n${wrappedCore}${inline(addon, 'syncAddon')}
function loadBilibili(scopedAxios) {
const module = { exports: {} };
const exports = module.exports;
${boundedUpstream}
${measuredSource}
return { plugin: module.exports, getCid, getRid, getMeasuredSource };
}
const officialBilibili = loadBilibili();
module.exports = syncAddon.enhance(officialBilibili.plugin, loadBilibili(syncAddon.boundedAxios()), lyricCore,
  officialBilibili.getMeasuredSource);
`;

const smartPlugin = audit(smart, 'smart-lyric.js', smartDeps);
const biliPlugin = audit(bili, 'bilibili-sync.js', biliDeps);
assert.equal(smartPlugin.platform, '智能歌词聚合');
assert.equal(smartPlugin.author, 'FthrLinnCdr');
assert.equal(smartPlugin.version, '0.2.1');
assert.equal(smartPlugin.version, require('../package.json').version);
assert.equal(smartPlugin.srcUrl, SMART_URL);
assert.equal(smartPlugin.cacheControl, 'no-cache');
assert.equal(JSON.stringify(smartPlugin.supportedSearchType), '["lyric"]');
assert.equal(typeof smartPlugin.search, 'function');
assert.equal(typeof smartPlugin.getLyric, 'function');
assert.equal(biliPlugin.platform, 'bilibili');
assert.equal(biliPlugin.version, '0.3.5-sync');
assert.doesNotMatch(bili, /expo\.builtin|getAdapter|unsupported_transport|hasBuiltinMarker/,
  'bilibili-sync.js must not reintroduce host transport gates');
assert.equal(biliPlugin.srcUrl, BILI_URL);
assert.ok(biliPlugin.userVariables.some(entry => entry.key === 'sessdata'));
assert.ok(biliPlugin.userVariables.some(entry => entry.key === 'showSyncStatus'));
assert.ok(biliPlugin.userVariables.some(entry => entry.key === 'enableLoudness'));
assert.equal(typeof biliPlugin.getLyric, 'function');
for (const key of Object.keys(base)) {
  if (key === 'version' || key === 'srcUrl') continue;
  if (typeof base[key] === 'function') {
    assert.equal(typeof biliPlugin[key], 'function', `Lost method ${key}`);
    if (key === 'getMediaSource') continue;
    assert.equal(biliPlugin[key].toString(), base[key].toString(), `Changed upstream method ${key}`);
  } else {
    assert.equal(JSON.stringify(biliPlugin[key]), JSON.stringify(base[key]), `Lost/changed upstream metadata ${key}`);
  }
}

const template = plugin => ({ name: plugin.platform, url: plugin.srcUrl, version: plugin.version });
const files = {
  'smart-lyric.js': smart,
  'bilibili-sync.js': bili,
  'plugins.json': JSON.stringify({ plugins: [template(smartPlugin), template(biliPlugin)] }, null, 2) + '\n',
};
console.log(`Sandbox audits passed for both artifacts; ${legacyMethods.length - 1} unchanged official methods, playback wrapper, metadata and transport guard verified.`);
const dist = path.join(root, 'dist');
for (const dir of (archive ? [dist, archive] : [dist])) fs.mkdirSync(dir, { recursive: true });
for (const [name, content] of Object.entries(files)) {
  const bytes = Buffer.from(content, 'utf8');
  const local = path.join(dist, name);
  fs.writeFileSync(local, bytes);
  assert.ok(fs.readFileSync(local).equals(bytes), `Build read-back mismatch: ${local}`);
  if (archive) {
    const target = path.join(archive, name);
    fs.copyFileSync(local, target);
    assert.ok(fs.readFileSync(target).equals(bytes), `Archive read-back mismatch: ${target}`);
  }
  console.log(`${name} ${createHash('sha256').update(bytes).digest('hex')}${archive ? ' (dist + archive byte-identical)' : ' (dist read-back verified)'}`);
}
