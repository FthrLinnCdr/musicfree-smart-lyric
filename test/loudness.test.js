'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const artifact = path.join(root, 'dist', 'bilibili-sync.js');
const baseline = path.join(root, 'vendor', 'bilibili-upstream.js');
const deps = ['axios', 'cheerio', 'crypto-js', 'dayjs', 'he'];
const item = { id: 'BV1loud00001', bvid: 'BV1loud00001', aid: 202, cid: 404, duration: 210, title: '测试歌曲' };
const dashAudios = [
  { bandwidth: 64000, baseUrl: 'https://upos.bilivideo.com/audio-low.m4s' },
  { bandwidth: 128000, baseUrl: 'https://upos.bilivideo.com/audio-std.m4s' },
  { bandwidth: 192000, baseUrl: 'https://upos.bilivideo.com/audio-high.m4s' },
  { bandwidth: 320000, baseUrl: 'https://upos.bilivideo.com/audio-super.m4s' },
];
const ok = data => ({ status: 200, data });
const plain = obj => JSON.parse(JSON.stringify(obj));

function loadPlugin(handler, { env, file = artifact } = {}) {
  const calls = [];
  const mock = {
    async get(url, options = {}) {
      calls.push({ method: 'get', url, pathname: new URL(url).pathname, params: options.params });
      return handler(url, options);
    },
    async post(url, data, options = {}) {
      calls.push({ method: 'post', url, pathname: new URL(url).pathname, params: options.params });
      return handler(url, options);
    },
  };
  mock.default = mock;
  const moduleShim = { exports: {} };
  const context = vm.createContext({
    module: moduleShim,
    exports: moduleShim.exports,
    Buffer: undefined,
    atob: undefined,
    TextDecoder: undefined,
    process: undefined,
    ...(env !== undefined ? { env } : {}),
    require(name) {
      if (name === 'axios') return mock;
      assert.ok(deps.includes(name), `Unexpected dependency: ${name}`);
      return require(name);
    },
  });
  new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }).runInContext(context);
  return { plugin: moduleShim.exports, calls };
}

function playurlResponse({ volume, useDurl = false } = {}) {
  const data = useDurl
    ? { durl: [{ url: 'https://upos.bilivideo.com/fallback.flv' }] }
    : { dash: { audio: dashAudios.map(row => ({ ...row })) } };
  if (volume !== undefined) data.volume = volume;
  return ok({ code: 0, data });
}

test('default-on loudness passthrough attaches valid measured_i and measured_tp without altering playback fields', async () => {
  const quiet = { measured_i: -24.5, measured_tp: -5.2 };
  const loud = { measured_i: -7.8, measured_tp: 1.9 };
  const cases = [
    ['no env', undefined, quiet],
    ['empty userVariables', { userVariables: {} }, loud],
    ['explicit 1', { userVariables: { enableLoudness: '1' } }, quiet],
    ['async getUserVariables override on', { userVariables: { enableLoudness: '0' }, getUserVariables: async () => ({ enableLoudness: '1' }) }, loud],
  ];
  for (const [label, env, volume] of cases) {
    const old = loadPlugin(() => playurlResponse({ volume }), { file: baseline });
    const cur = loadPlugin(() => playurlResponse({ volume }), { env });
    const expected = await old.plugin.getMediaSource(item, 'high');
    const actual = await cur.plugin.getMediaSource(item, 'high');
    assert.equal(cur.calls.filter(c => c.pathname === '/x/player/playurl').length, 1, label);
    assert.deepEqual(plain({ url: actual.url, headers: actual.headers }), plain(expected), label);
    assert.equal(actual.loudness, volume.measured_i, label);
    assert.equal(actual.peak, volume.measured_tp, label);
  }
});

test('disable values bypass loudness completely and return exact upstream shape', async () => {
  const volume = { measured_i: -18.3, measured_tp: -0.7 };
  for (const flag of ['0', 'false', 'off', 'no', '关闭', ' FALSE ', ' Off ']) {
    const old = loadPlugin(() => playurlResponse({ volume }), { file: baseline });
    const cur = loadPlugin(() => playurlResponse({ volume }), { env: { userVariables: { enableLoudness: flag } } });
    const expected = await old.plugin.getMediaSource(item, 'standard');
    const actual = await cur.plugin.getMediaSource(item, 'standard');
    assert.deepEqual(plain(actual), plain(expected), `flag=${flag}`);
    assert.equal(Object.hasOwn(actual, 'loudness'), false, `loudness leaked for flag=${flag}`);
    assert.equal(Object.hasOwn(actual, 'peak'), false, `peak leaked for flag=${flag}`);
  }
});

test('switch changes on the same instance read volume once when enabled and never when disabled', async () => {
  let reads = 0;
  const env = { userVariables: {} };
  const cur = loadPlugin(() => {
    const response = playurlResponse();
    Object.defineProperty(response.data.data, 'volume', {
      get() { reads++; return { measured_i: -16, measured_tp: -1 }; },
    });
    return response;
  }, { env });
  for (const flag of [true, false, 0, '关闭', '1']) {
    env.userVariables.enableLoudness = flag;
    const source = await cur.plugin.getMediaSource(item, 'high');
    const enabled = flag === true || flag === '1';
    assert.equal(Object.hasOwn(source, 'loudness'), enabled);
    assert.equal(Object.hasOwn(source, 'peak'), enabled);
    assert.equal(reads, flag === '1' ? 2 : 1);
  }
  assert.equal(cur.calls.length, 5);
});

test('getUserVariables rejection falls back to legacy env.userVariables.enableLoudness', async () => {
  const volume = { measured_i: -16.2, measured_tp: -1.1 };
  const offEnv = {
    getUserVariables: async () => { throw new Error('host error'); },
    userVariables: { enableLoudness: '0' },
  };
  const offPlugin = loadPlugin(() => playurlResponse({ volume }), { env: offEnv });
  const offRes = await offPlugin.plugin.getMediaSource(item, 'high');
  assert.equal(Object.hasOwn(offRes, 'loudness'), false);
  assert.equal(Object.hasOwn(offRes, 'peak'), false);

  const onEnv = {
    getUserVariables: async () => { throw new Error('host error'); },
    userVariables: { enableLoudness: '1' },
  };
  const onPlugin = loadPlugin(() => playurlResponse({ volume }), { env: onEnv });
  const onRes = await onPlugin.plugin.getMediaSource(item, 'high');
  assert.equal(onRes.loudness, -16.2);
  assert.equal(onRes.peak, -1.1);
});

test('missing or empty volume safely omits both fields (old videos)', async () => {
  for (const volume of [undefined, null, {}, 'bad', []]) {
    const cur = loadPlugin(() => playurlResponse({ volume }));
    const res = await cur.plugin.getMediaSource(item, 'high');
    assert.equal(res.url, 'https://upos.bilivideo.com/audio-high.m4s');
    assert.equal(Object.hasOwn(res, 'loudness'), false);
    assert.equal(Object.hasOwn(res, 'peak'), false);
  }
});

test('range boundaries, silence-floor guard, and non-finite/non-number values are filtered per field', async () => {
  const cases = [
    // [name, volume, expectedLoudness, expectedPeak]
    ['lower valid bounds', { measured_i: -60, measured_tp: -60 }, -60, -60],
    ['upper valid bounds', { measured_i: -0.1, measured_tp: 6 }, -0.1, 6],
    ['silence floor excluded', { measured_i: -60.01, measured_tp: -1.5 }, undefined, -1.5],
    ['zero loudness excluded', { measured_i: 0, measured_tp: -0.5 }, undefined, -0.5],
    ['positive loudness excluded', { measured_i: 1.2, measured_tp: 0 }, undefined, 0],
    ['peak below -60 excluded', { measured_i: -14, measured_tp: -60.01 }, -14, undefined],
    ['peak above +6 excluded', { measured_i: -14, measured_tp: 6.01 }, -14, undefined],
    ['NaN and Infinity excluded', { measured_i: Number.NaN, measured_tp: Number.POSITIVE_INFINITY }, undefined, undefined],
    ['negative Infinity excluded', { measured_i: Number.NEGATIVE_INFINITY, measured_tp: Number.NaN }, undefined, undefined],
    ['numeric strings excluded', { measured_i: '-14.0', measured_tp: '-1.0' }, undefined, undefined],
    ['null and boolean excluded', { measured_i: null, measured_tp: true }, undefined, undefined],
    ['only loudness present', { measured_i: -19.4 }, -19.4, undefined],
    ['only peak present', { measured_tp: -2.3 }, undefined, -2.3],
  ];
  for (const [name, volume, expL, expP] of cases) {
    const cur = loadPlugin(() => playurlResponse({ volume }));
    const res = await cur.plugin.getMediaSource(item, 'high');
    if (expL === undefined) {
      assert.equal(Object.hasOwn(res, 'loudness'), false, `${name}: loudness should be omitted`);
    } else {
      assert.equal(res.loudness, expL, `${name}: loudness mismatch`);
    }
    if (expP === undefined) {
      assert.equal(Object.hasOwn(res, 'peak'), false, `${name}: peak should be omitted`);
    } else {
      assert.equal(res.peak, expP, `${name}: peak mismatch`);
    }
  }
});

test('quality selection, durl fallback, and missing cid lookup preserve loudness metadata', async () => {
  const volume = { measured_i: -15.6, measured_tp: -0.8 };
  const qualities = [
    ['low', 'https://upos.bilivideo.com/audio-low.m4s'],
    ['standard', 'https://upos.bilivideo.com/audio-std.m4s'],
    ['high', 'https://upos.bilivideo.com/audio-high.m4s'],
    ['super', 'https://upos.bilivideo.com/audio-super.m4s'],
  ];
  for (const [quality, expectedUrl] of qualities) {
    const cur = loadPlugin(() => playurlResponse({ volume }));
    const res = await cur.plugin.getMediaSource(item, quality);
    assert.equal(res.url, expectedUrl, quality);
    assert.equal(res.loudness, -15.6, quality);
    assert.equal(res.peak, -0.8, quality);
  }

  const durl = loadPlugin(() => playurlResponse({ volume, useDurl: true }));
  const durlRes = await durl.plugin.getMediaSource(item, 'high');
  assert.equal(durlRes.url, 'https://upos.bilivideo.com/fallback.flv');
  assert.equal(durlRes.loudness, -15.6);
  assert.equal(durlRes.peak, -0.8);

  const noCid = loadPlugin(url => {
    if (url.includes('/x/web-interface/view')) return ok({ code: 0, data: { cid: 505 } });
    return playurlResponse({ volume });
  });
  const noCidRes = await noCid.plugin.getMediaSource({ ...item, cid: undefined }, 'high');
  assert.equal(noCid.calls.find(c => c.pathname === '/x/player/playurl').params.cid, 505);
  assert.equal(noCidRes.loudness, -15.6);
  assert.equal(noCidRes.peak, -0.8);
});
