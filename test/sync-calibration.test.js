'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const artifact = path.join(root, 'dist', 'bilibili-sync.js');
const baseline = path.join(root, 'vendor', 'bilibili-upstream.js');
const deps = ['axios', 'cheerio', 'crypto-js', 'dayjs', 'he'];
const fakeSession = 'offline-fixture%2Cvalue';
const fakeCookie = `SESSDATA=${fakeSession}`;
const glyphSession = 'SESSION_LEAK_ab12CD3';
const browserUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const browserOrigin = 'https://www.bilibili.com';
const item = { id: 'BV1test00001', bvid: 'BV1test00001', aid: 101, cid: 303, duration: 269, title: '晴天 周杰伦' };
const texts = ['故事的小黄花', '从出生那年就飘着', '童年的荡秋千', '听见风吹过来', '教室窗边的苹果'];
const times = [10, 20, 30, 40, 50];
const studio = ['[ti:晴天]', '[ar:周杰伦]', '[00:01.230][00:08.00]作词：周杰伦',
  ...texts.map((text, i) => `[00:${times[i]}.000]${text}`)].join('\n');
const translation = '[by:fixture]\n[00:01.000][00:15.02]translation';
const actor = { title: '晴天', author: '周杰伦', bvid: item.bvid, aid: item.aid, duration: '04:29' };
const plain = obj => JSON.parse(JSON.stringify(obj));
const ok = data => ({ status: 200, data });
const kugouLrc = str => ok({ content: Buffer.from(str, 'utf8').toString('base64') });
const ticket = ok({ data: { nav: { img: `https://i0.hdslb.com/${'0123456789abcdef'.repeat(2)}.png`,
  sub: `https://i0.hdslb.com/${'abcdef0123456789'.repeat(2)}.png` } } });
const player = subtitles => ok({ code: 0, data: { subtitle: { subtitles } } });
const track = (lan, name = lan) => ({ lan, subtitle_url: `//aisubtitle.hdslb.com/${name}.json` });
const subtitles = (delta, count = texts.length, lineTexts = texts) => times.slice(0, count).map((time, i) =>
  ({ from: time + (Array.isArray(delta) ? delta[i] : delta), to: time + 1, content: lineTexts[i] }));

const androidHost = { os: 'android', appVersion: '0.6.1' };
const sessionEnv = { userVariables: { sessdata: fakeSession } };

function statusOffEnv(env) {
  const base = env && typeof env === 'object' ? env : {};
  const result = { ...base };
  if (typeof base.getUserVariables === 'function') {
    const original = base.getUserVariables;
    result.getUserVariables = async () => ({ showSyncStatus: '0', ...(await original()) });
  }
  result.userVariables = { showSyncStatus: '0', ...(base.userVariables || {}) };
  return result;
}

function setup(handler, { env, file = artifact, statusOff = true } = {}) {
  const resolvedEnv = statusOff ? statusOffEnv(env) : env;
  const calls = [];
  const assertions = [];
  const handle = async (method, url, options = {}) => {
    const parsed = new URL(url);
    const call = { method, url: parsed, path: parsed.pathname, options,
      params: options.params || Object.fromEntries(parsed.searchParams) };
    calls.push(call);
    try {
      assert.equal(parsed.protocol, 'https:');
      const officialAccount = parsed.origin === 'https://api.bilibili.com' && /^\/x\/player\/(?:wbi\/)?v2$/.test(call.path);
      const headers = options.headers || {};
      if (officialAccount) {
        assert.equal(headers.Cookie, fakeCookie);
        assert.equal(headers.Referer, 'https://www.bilibili.com/');
        assert.equal(headers.Origin, browserOrigin);
        assert.equal(headers['User-Agent'], browserUA);
        assert.equal(headers.Accept, 'application/json, text/plain, */*');
        assert.equal(options.timeout, 8000);
        assert.equal(options.maxRedirects, 0);
        assert.equal(options.withCredentials, false);
      } else {
        assert.ok(!JSON.stringify({ url, options }).includes(fakeSession), 'account value escaped metadata request');
        if (parsed.hostname.endsWith('.hdslb.com')) {
          assert.equal(options.timeout, 8000);
          assert.equal(options.withCredentials, false);
          assert.equal(options.maxRedirects, undefined);
          assert.equal(headers.Referer, 'https://www.bilibili.com/');
          assert.equal(headers['User-Agent'], browserUA);
          assert.ok(!Object.keys(headers).some(key => key.toLowerCase() === 'cookie'));
        }
      }
    } catch (error) { assertions.push(error); throw error; }
    return handler(call);
  };
  // Pure React Native-like host: only axios.get/post exist; no getAdapter, no fetch, no AbortController.
  const axios = {
    get: (url, options) => handle('GET', url, options),
    post: (url, _body, options) => handle('POST', url, options),
  };
  axios.default = axios;
  const moduleShim = { exports: {} };
  const context = vm.createContext({
    module: moduleShim, exports: moduleShim.exports, env: resolvedEnv,
    fetch: undefined, AbortController: undefined,
    Buffer: undefined, atob: undefined, TextDecoder: undefined, process: undefined,
    require(name) {
      assert.ok(deps.includes(name), `Unexpected dependency ${name}`);
      return name === 'axios' ? axios : require(name);
    },
  });
  new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }).runInContext(context);
  assert.equal(
    vm.runInContext('typeof Buffer + typeof atob + typeof TextDecoder + typeof process + typeof fetch + typeof AbortController', context),
    'undefined'.repeat(6),
  );
  return { plugin: moduleShim.exports, calls, verify: () => assert.deepEqual(assertions, []) };
}

function studioSource(call, duration = 269) {
  if (call.path === '/api/search/get/web') return ok({ result: { songs: [{ id: 42, name: '晴天',
    artists: [{ name: '周杰伦' }], duration: duration * 1000 }] } });
  if (call.path === '/api/song/lyric') return ok({ lrc: { lyric: studio }, tlyric: { lyric: translation } });
  return ok(null);
}

function withAI(body, config = {}) {
  return setup(call => {
    if (call.path.endsWith('GenWebTicket')) return ticket;
    if (call.path === '/x/player/wbi/v2') return player([track('ai-en'), track('ai-zh')]);
    if (call.path === '/ai-zh.json') return ok({ body });
    return config.noStudio ? ok(null) : studioSource(call, config.duration);
  }, { env: config.env || sessionEnv, statusOff: config.statusOff ?? true });
}

const officialMethods = ['search', 'getMediaSource', 'getAlbumInfo', 'getArtistWorks', 'getTopLists',
  'getTopListDetail', 'importMusicSheet', 'getMusicComments'];

function legacyFixtures(call) {
  switch (call.path) {
    case '/x/frontend/finger/spi': return ok({ data: { b_3: 'anonymous-3', b_4: 'anonymous-4' } });
    case '/x/web-interface/search/type': return ok({ data: { numResults: 1, result: [call.params.search_type === 'bili_user' ? { uname: '歌手', mid: 1 } : actor] } });
    case '/x/web-interface/view': return ok({ data: { cid: item.cid, duration: 269, pages: [{ cid: item.cid }, { cid: 304, duration: 82, part: '第二分P' }] } });
    case '/x/player/playurl': return ok({ data: { dash: { audio: [{ bandwidth: 1, baseUrl: 'https://audio.bilivideo.com/fake' }] } } });
    case '/x/space/wbi/arc/search': return ok({ data: { page: { pn: 1, ps: 30, count: 1 }, list: { vlist: [actor] } } });
    case '/x/web-interface/popular/series/list': return ok({ data: { list: [{ subject: '周榜', number: 1 }] } });
    case '/x/web-interface/ranking/v2': return ok({ data: { list: [actor] } });
    case '/x/v3/fav/resource/list': return ok({ data: { medias: [{ ...actor, id: 101, upper: { name: '周杰伦' } }], has_more: false } });
    case '/x/v2/reply/wbi/main': return ok({ data: { replies: [{ rpid: 1, member: { uname: '评论者' }, content: { message: '示例' }, ctime: 1000 }] } });
    default: return call.path.endsWith('GenWebTicket') ? ticket : ok(null);
  }
}

test('final enhanced entry preserves the eight upstream methods and behavior for nonempty old records', async () => {
  console.log(`Sandbox input: ${artifact}`);
  const old = setup(legacyFixtures, { file: baseline });
  const upgraded = setup(legacyFixtures);
  const { plugin } = upgraded;
  assert.equal(plugin.platform, 'bilibili');
  assert.equal(plugin.version, '0.3.5-sync');
  assert.equal(plugin.srcUrl, 'https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/bilibili-sync.js');
  assert.ok(plugin.userVariables.some(row => row.key === 'sessdata'));
  assert.ok(plugin.userVariables.some(row => row.key === 'showSyncStatus'));
  assert.ok(plugin.userVariables.some(row => row.key === 'enableLoudness'));
  assert.equal(typeof plugin.getLyric, 'function');
  for (const name of ['primaryKey', 'hints', 'supportedSearchType']) assert.deepEqual(plain(plugin[name]), plain(old.plugin[name]));
  const cases = [
    ['search', ['晴天', 1, 'music']], ['search', ['歌手', 1, 'artist']], ['getMediaSource', [item, 'high']],
    ['getAlbumInfo', [{ ...item, cid: undefined }]], ['getArtistWorks', [{ id: 1 }, 1, 'music']], ['getTopLists', []],
    ['getTopListDetail', [{ id: 'ranking/v2?rid=3&type=all' }]], ['importMusicSheet', ['https://www.bilibili.com/list/ml55']],
    ['getMusicComments', [item]],
  ];
  assert.deepEqual([...new Set(cases.map(([name]) => name))], officialMethods);
  for (const [name, args] of cases) {
    if (name !== 'getMediaSource') assert.equal(plugin[name].toString(), old.plugin[name].toString(), name);
    const actual = plain(await plugin[name](...args));
    const expected = plain(await old.plugin[name](...args));
    assert.deepEqual(actual, expected, name);
    assert.ok(Object.keys(actual).length, name);
  }
  old.verify(); upgraded.verify();
});

test('pure React Native Android host (no fetch, no getAdapter) supports CC direct and AI +8.5 s calibration', async () => {
  const env = { ...androidHost, ...sessionEnv };
  const ccLrc = subtitles(0, 5).map(row => `[00:${String(row.from).padStart(2, '0')}.00]${row.content}`).join('\n');
  const cc = setup(call => {
    if (call.path.endsWith('GenWebTicket')) return ticket;
    if (call.path === '/x/player/wbi/v2') return ok(JSON.stringify({ code: 0, data: { subtitle: { subtitles: [track('zh-Hans')] } } }));
    if (call.path === '/zh-Hans.json') return ok(JSON.stringify({ body: subtitles(0, 5) }));
    return studioSource(call);
  }, { env });
  assert.deepEqual(plain(await cc.plugin.getLyric(item)), { rawLrc: ccLrc });
  const signed = cc.calls.find(call => call.path === '/x/player/wbi/v2');
  assert.equal(signed.params.cid, item.cid);
  assert.equal(signed.params.bvid, item.bvid);
  assert.match(signed.params.w_rid, /^[0-9a-f]{32}$/);
  cc.verify();

  const ai = withAI(subtitles(8.5, 4, ['故事的小皇花', ...texts.slice(1)]), { env });
  const out = plain(await ai.plugin.getLyric(item));
  assert.match(out.rawLrc, /\[00:18\.50\]故事的小黄花/);
  assert.equal(out.translation, '[by:fixture]\n[00:09.50][00:23.52]translation');
  ai.verify();
});

test('Chinese manual CC wins over other CC and AI; only official signed metadata carries the mock session', async () => {
  const run = setup(call => {
    if (call.path.endsWith('GenWebTicket')) return ticket;
    if (call.path === '/x/player/wbi/v2') return player([track('ai-zh'), track('en'), track('zh-Hans')]);
    if (call.path === '/zh-Hans.json') return ok({ body: [
      { from: '12.999', content: '  最后一句 ' }, { from: 1, content: '  ' }, { from: 'bad', content: '无效时间' },
      { from: -1, content: '第一句' }, { from: 1.23, content: '第二句' }, { from: 5.2, content: '第三句' },
      { from: 9.4, content: '第四句' },
    ] });
    return studioSource(call);
  }, { env: { getUserVariables: async () => ({ sessdata: ` SESSDATA= ${fakeSession}; other=mock ` }) } });
  assert.deepEqual(plain(await run.plugin.getLyric(item)), {
    rawLrc: '[00:00.00]第一句\n[00:01.23]第二句\n[00:05.20]第三句\n[00:09.40]第四句\n[00:13.00]最后一句',
  });
  assert.deepEqual(run.calls.filter(call => call.url.hostname === 'aisubtitle.hdslb.com').map(call => call.path), ['/zh-Hans.json']);
  run.verify();
});

test('AI +8.5 s calibrates despite one ASR homophone, recalculates multiple tags and shifts translation', async () => {
  const run = withAI(subtitles(8.5, 4, ['故事的小皇花', ...texts.slice(1)]));
  const out = plain(await run.plugin.getLyric(item));
  assert.equal(out.rawLrc, ['[ti:晴天]', '[ar:周杰伦]', '[00:09.73][00:16.50]作词：周杰伦',
    ...texts.map((text, i) => `[00:${times[i] + 8}.50]${text}`)].join('\n'));
  assert.equal(out.translation, '[by:fixture]\n[00:09.50][00:23.52]translation');
  assert.doesNotMatch(out.rawLrc, /\[offset:/);
  assert.ok(!run.calls.some(call => call.path === '/ai-en.json'));
  run.verify();
});

test('AI -4.2 s clamps negative tags to zero and keeps untouched metadata', async () => {
  const run = withAI(subtitles(-4.2));
  const out = plain(await run.plugin.getLyric(item));
  assert.equal(out.rawLrc, ['[ti:晴天]', '[ar:周杰伦]', '[00:00.00][00:03.80]作词：周杰伦',
    ...texts.map((text, i) => `[00:${String(times[i] - 5).padStart(2, '0')}.80]${text}`)].join('\n'));
  assert.equal(out.translation, '[by:fixture]\n[00:00.00][00:10.82]translation');
  run.verify();
});

test('variable drift MAD > 1.5 reverts to AI LRC rather than shifting studio or translation', async () => {
  const run = withAI(subtitles([0, 3, 6, 9, 12]));
  const out = plain(await run.plugin.getLyric(item));
  assert.deepEqual(out, { rawLrc: [10, 23, 36, 49, 62].map((second, i) =>
    `[0${Math.floor(second / 60)}:${String(second % 60).padStart(2, '0')}.00]${texts[i]}`).join('\n') });
  run.verify();
});

test('insufficient anchors or no rolling source: trust studio within 8 s, otherwise use AI', async () => {
  const body = [...subtitles(10, 3), { from: 11.23, content: '作词：周杰伦' }, { from: 18, content: '作词：周杰伦' }];
  for (const options of [{ duration: 261 }, { duration: 260 }, { noStudio: true }]) {
    const run = withAI(body, options);
    const out = plain(await run.plugin.getLyric(item));
    if (options.duration === 261) assert.deepEqual(out, { rawLrc: studio, translation });
    else assert.deepEqual(out, { rawLrc: '[00:11.23]作词：周杰伦\n[00:18.00]作词：周杰伦\n[00:20.00]故事的小黄花\n[00:30.00]从出生那年就飘着\n[00:40.00]童年的荡秋千' });
    run.verify();
  }
});

test('no cookie or invalid header: zero subtitle or signing calls', async () => {
  for (const options of [{}, { env: { userVariables: { sessdata: '  ' } } },
    { env: { userVariables: { sessdata: `${fakeSession}\r\nInjected: yes` } } }]) {
    const run = setup(studioSource, options);
    assert.deepEqual(plain(await run.plugin.getLyric(item)), { rawLrc: studio, translation });
    assert.equal(run.calls.filter(call => call.url.hostname.endsWith('bilibili.com')).length, 0);
    run.verify();
  }
});

test('unsupported WBI or signer failure falls back to official v2, not to external URLs', async () => {
  for (const failSigner of [true, false]) {
    const run = setup(call => {
      if (call.path.endsWith('GenWebTicket')) return failSigner ? ok({}) : ticket;
      if (call.path === '/x/player/wbi/v2') return ok({ code: -404 });
      if (call.path === '/x/player/v2') return player([
        { lan: 'zh-CN', subtitle_url: 'https://aisubtitle.hdslb.com@evil.invalid/cc.json' },
        { lan: 'zh-CN', subtitle_url: 'http://aisubtitle.hdslb.com/cc.json' },
        track('zh-CN', 'tiny'), track('ai-zh'),
      ]);
      if (call.path === '/tiny.json') return ok({ body: subtitles(0, 4) });
      if (call.path === '/ai-zh.json') return ok({ body: subtitles(2, 3) });
      return ok(null);
    }, { env: { getUserVariables() { throw new Error('older environment'); }, userVariables: { sessdata: fakeSession } } });
    assert.match((await run.plugin.getLyric(item)).rawLrc, /^\[00:12.00\]故事的小黄花/);
    assert.deepEqual(run.calls.filter(call => call.path.startsWith('/x/player/')).map(call => call.path),
      failSigner ? ['/x/player/v2'] : ['/x/player/wbi/v2', '/x/player/v2']);
    assert.deepEqual(run.calls.filter(call => call.url.hostname === 'aisubtitle.hdslb.com').map(call => call.path), ['/tiny.json', '/ai-zh.json']);
    assert.ok(!run.calls.some(call => call.url.hostname === 'evil.invalid' || call.path === '/cc.json'));
    run.verify();
  }
});

test('login requirement, invalid session, rate limit, and redirect do not retry or fetch any subtitle', async () => {
  const responses = [ok({ code: 0, data: { need_login_subtitle: true, subtitle: { subtitles: [track('zh-CN')] } } }),
    ok({ code: -101 }), { status: 429 }, { status: 302, headers: { location: 'https://evil.invalid/collect' } }];
  for (const response of responses) {
    const run = setup(call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') return response;
      return studioSource(call);
    }, { env: sessionEnv });
    assert.deepEqual(plain(await run.plugin.getLyric(item)), { rawLrc: studio, translation });
    assert.deepEqual(run.calls.filter(call => call.path.startsWith('/x/player/')).map(call => call.path), ['/x/player/wbi/v2']);
    assert.ok(!run.calls.some(call => ['aisubtitle.hdslb.com', 'evil.invalid'].includes(call.url.hostname)));
    run.verify();
  }
});

async function listenLoopback(t, listener) {
  const server = http.createServer(listener);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  return `http://127.0.0.1:${server.address().port}`;
}

test('real Node Axios stops at a loopback redirect for official player request without contacting second origin', async t => {
  const seen = [];
  let secondOrigin = 0;
  const sink = await listenLoopback(t, (_req, res) => { secondOrigin++; res.end(); });
  const first = await listenLoopback(t, (req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie });
    res.writeHead(302, { Location: `${sink}/never-follow` }).end();
  });
  const realAxios = require('axios');
  const run = setup(call => {
    if (call.path.endsWith('GenWebTicket')) return ticket;
    if (call.path === '/x/player/wbi/v2') {
      return realAxios.get(`${first}${call.path}`, { ...call.options, proxy: false });
    }
    return studioSource(call);
  }, { env: sessionEnv });
  assert.deepEqual(plain(await run.plugin.getLyric(item)), { rawLrc: studio, translation });
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /^\/x\/player\/wbi\/v2\?/);
  assert.equal(seen[0].cookie, fakeCookie);
  assert.equal(secondOrigin, 0);
  run.verify();
});

test('view chooses the specified page duration, then exact match outranks wrong length and variant', async () => {
  const run = setup(call => {
    if (call.path === '/x/web-interface/view') return ok({ data: { cid: 1, duration: 489,
      pages: [{ cid: 1, duration: 220 }, { cid: 303, duration: 269 }] } });
    if (call.path === '/search') return ok({ candidates: [
      { id: 5, accesskey: 'key', song: '晴天', singer: '周杰伦', duration: 220000 },
      { id: 6, accesskey: 'key', song: '晴天', singer: '周杰伦', album: 'DJ', duration: 269000 },
    ] });
    return studioSource(call);
  });
  assert.deepEqual(plain(await run.plugin.getLyric({ ...item, duration: undefined })), { rawLrc: studio, translation });
  assert.equal(run.calls.find(call => call.path === '/search').params.duration, 269000);
  assert.equal(run.calls.find(call => call.path === '/x/web-interface/view').options.timeout, 8000);
  assert.ok(!run.calls.some(call => call.path === '/download'));
  run.verify();
});

test('actual Kugou LRC header catches Top-1 disguised DJ and uses Top-2; explicit DJ is retained', async () => {
  const hiddenDJ = '[ti:晴天 (DJ 小样)]\n[ar:周杰伦]\n[00:05.00]错版';
  for (const explicit of [false, true]) {
    const run = setup(call => {
      if (call.path === '/search') return ok({ candidates: [1, 2].map(id => ({ id, accesskey: 'key',
        song: explicit ? '晴天 DJ' : '晴天', singer: '周杰伦', duration: 269000 })) });
      if (call.path === '/download') return kugouLrc(call.params.id === '1' ? hiddenDJ : studio);
      return ok(null);
    });
    const out = await run.plugin.getLyric(explicit ? { ...item, title: '晴天 DJ' } : item);
    assert.equal(out.rawLrc, explicit ? hiddenDJ : studio);
    assert.deepEqual(run.calls.filter(call => call.path === '/download').map(call => call.params.id), explicit ? ['1'] : ['1', '2']);
    run.verify();
  }
});

test('with rolling endpoints empty or invalid, fall back to clean lyrics.net.cn plain text, then empty', async () => {
  for (const hasText of [true, false]) {
    const run = setup(call => {
      if (call.path === '/search/') return ok('<main><a href="/lyrics/1">晴天-周杰伦</a></main>');
      if (call.path === '/lyrics/1' && hasText) return ok('<div class="lyrics_main"><div>第一句<a>广告</a></div><div>第二句</div></div>');
      return ok(null);
    });
    assert.deepEqual(plain(await run.plugin.getLyric(item)), { rawLrc: hasText ? '第一句\n第二句' : '' });
    assert.ok(run.calls.some(call => call.path === '/lyrics/1'));
    run.verify();
  }
});

const firstLine = out => (out.rawLrc || '').split('\n')[0];
const playerCase = response => call => {
  if (call.path.endsWith('GenWebTicket')) return ticket;
  if (call.path === '/x/player/wbi/v2') return response;
  return studioSource(call);
};
const ccCase = call => {
  if (call.path.endsWith('GenWebTicket')) return ticket;
  if (call.path === '/x/player/wbi/v2') return player([track('zh-Hans')]);
  if (call.path === '/zh-Hans.json') return ok({ body: subtitles(0, 5) });
  return studioSource(call);
};
const aiCase = body => call => {
  if (call.path.endsWith('GenWebTicket')) return ticket;
  if (call.path === '/x/player/wbi/v2') return player([track('ai-zh')]);
  if (call.path.endsWith('/ai-zh.json')) return ok({ body });
  return studioSource(call);
};

test('showSyncStatus default-on: every branch prints a sanitized first-line label', async () => {
  const cases = [
    ['CC 直出', 'B站CC字幕 (zh-Hans)', sessionEnv, ccCase, item],
    ['AI 校准', 'B站AI校准 +8.5s (网易云)', sessionEnv,
      aiCase(subtitles(8.5, 4, ['故事的小皇花', ...texts.slice(1)])), item],
    ['AI 漂移', 'B站AI字幕直出 (变速/漂移)', sessionEnv, aiCase(subtitles([0, 3, 6, 9, 12])), item],
    ['AI 锚点不足', '时长匹配 (AI校准锚点不足，保留原版)', sessionEnv,
      aiCase([...subtitles(10, 3), { from: 11.23, content: '作词：周杰伦' }, { from: 18, content: '作词：周杰伦' }]),
      { ...item, duration: 261 }],
    ['AI 无原版词', 'B站AI字幕直出 (无原版词)', sessionEnv, call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') return player([track('ai-zh')]);
      if (call.path.endsWith('/ai-zh.json')) return ok({ body: subtitles(0, 5) });
      return ok(null);
    }, item],
    ['未填 SESSDATA', '时长匹配 (未填SESSDATA)', {}, studioSource, item],
    ['格式异常', '时长匹配 (SESSDATA格式异常)', { userVariables: { sessdata: `${fakeSession}\r\nInjected: yes` } }, studioSource, item],
    ['缺 CID', '时长匹配 (缺视频CID)', sessionEnv, studioSource, { title: item.title, duration: item.duration }],
    ['need_login', '时长匹配 (SESSDATA失效/被拒 need_login)', sessionEnv,
      playerCase(ok({ code: 0, data: { need_login_subtitle: true, subtitle: { subtitles: [track('zh-CN')] } } })), item],
    ['业务码被拒', '时长匹配 (SESSDATA失效/被拒 code=-101)', sessionEnv, playerCase(ok({ code: -101 })), item],
    ['HTTP 被拒', '时长匹配 (SESSDATA失效/被拒 HTTP 429)', sessionEnv, playerCase({ status: 429 }), item],
    ['无 B 站字幕', '时长匹配 (该视频无B站字幕)', sessionEnv, playerCase(player([])), item],
    ['网络失败', '时长匹配 (B站字幕失败 player:Error)', sessionEnv, call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2' || call.path === '/x/player/v2') throw new Error('offline');
      return studioSource(call);
    }, item],
    ['纯文本兜底', '纯文本兜底 (lyrics.net.cn)', {}, call => {
      if (call.path === '/search/') return ok('<main><a href="/lyrics/1">晴天-周杰伦</a></main>');
      if (call.path === '/lyrics/1') return ok('<div class="lyrics_main"><div>第一句</div><div>第二句</div><div>第三句</div></div>');
      return ok(null);
    }, item],
  ];
  for (const [name, label, env, handle, musicItem] of cases) {
    const run = setup(handle, { env, statusOff: false });
    const out = plain(await run.plugin.getLyric(musicItem));
    assert.equal(firstLine(out), `[00:00.00]♪ ${label}`, name);
    assert.ok(!JSON.stringify(out).includes(fakeSession), name);
    run.verify();
  }
});

test('showSyncStatus off values suppress the status line', async () => {
  for (const value of ['0', 'false', '关闭']) {
    const run = setup(ccCase, { env: { userVariables: { sessdata: fakeSession, showSyncStatus: value } }, statusOff: false });
    const out = plain(await run.plugin.getLyric(item));
    assert.ok(!out.rawLrc.includes('♪'), value);
    assert.ok(!out.rawLrc.startsWith('[00:00.00]♪'), value);
    assert.ok(out.rawLrc.includes('故事的小黄花'), value);
    run.verify();
  }
});

test('player HTTP 5xx or timeout reports a sanitized player tag without fallback or subtitle fetch', async () => {
  const cases = [
    ['HTTP 500', 'player:HTTP 500', { status: 500, data: { code: -404, message: 'server error' } }],
    ['timeout', 'player:ETIMEDOUT', () => { throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }); }],
  ];
  for (const [name, tag, response] of cases) {
    const run = setup(call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') return typeof response === 'function' ? response() : response;
      return studioSource(call);
    }, { env: sessionEnv, statusOff: false });
    const out = plain(await run.plugin.getLyric(item));
    assert.equal(firstLine(out), `[00:00.00]♪ 时长匹配 (B站字幕失败 ${tag})`, name);
    assert.deepEqual(run.calls.filter(call => call.path.startsWith('/x/player/')).map(call => call.path),
      ['/x/player/wbi/v2'], name);
    assert.ok(!run.calls.some(call => call.url.hostname === 'aisubtitle.hdslb.com'), name);
    assert.ok(!JSON.stringify(out).includes(fakeSession), name);
    run.verify();
  }
});

test('all subtitle downloads timing out report sub:ETIMEDOUT after checking every whitelisted track', async () => {
  const run = setup(call => {
    if (call.path.endsWith('GenWebTicket')) return ticket;
    if (call.path === '/x/player/wbi/v2') return player([track('zh-CN', 'one'), track('ai-zh', 'two')]);
    if (call.path === '/one.json' || call.path === '/two.json') {
      throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' });
    }
    return studioSource(call);
  }, { env: sessionEnv, statusOff: false });
  const out = plain(await run.plugin.getLyric(item));
  assert.equal(firstLine(out), '[00:00.00]♪ 时长匹配 (B站字幕失败 sub:ETIMEDOUT)');
  assert.deepEqual(run.calls.filter(call => call.url.hostname === 'aisubtitle.hdslb.com').map(call => call.path),
    ['/one.json', '/two.json']);
  assert.ok(!JSON.stringify(out).includes(fakeSession));
  run.verify();
});

test('sanitized error tags for player:ECONNABORTED / player:code=-400 / sub:HTTP 403 never leak message', async () => {
  const deniedError = Object.assign(new Error('secret=' + fakeSession), { code: 'ECONNABORTED' });
  const cases = [
    ['player:ECONNABORTED', call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') throw deniedError;
      return studioSource(call);
    }],
    ['player:code=-400', call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2' || call.path === '/x/player/v2') return { status: 200, data: { code: -400 } };
      return studioSource(call);
    }],
    ['sub:HTTP 403', call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') return player([track('zh-Hans')]);
      if (call.path === '/zh-Hans.json') return { status: 403 };
      return studioSource(call);
    }],
  ];
  for (const [tag, handler] of cases) {
    const run = setup(handler, { env: { ...androidHost, ...sessionEnv }, statusOff: false });
    const out = plain(await run.plugin.getLyric(item));
    assert.equal(firstLine(out), `[00:00.00]♪ 时长匹配 (B站字幕失败 ${tag})`, tag);
    assert.ok(!JSON.stringify(out).includes(fakeSession), `${tag}: session leaked`);
    assert.ok(!JSON.stringify(out).includes('secret='), `${tag}: raw error message leaked`);
    run.verify();
  }
});

test('glyph-legal synthetic code/name values collapse to ERR in player and sub branches', async () => {
  const glyphError = { code: glyphSession, name: glyphSession, message: 'secret=' + glyphSession };
  const cases = [
    ['player', call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') throw glyphError;
      return studioSource(call);
    }, 'player:ERR'],
    ['sub', call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') return player([track('zh-Hans')]);
      if (call.path === '/zh-Hans.json') throw glyphError;
      return studioSource(call);
    }, 'sub:ERR'],
  ];
  for (const [branch, handler, tag] of cases) {
    const run = setup(handler, { env: sessionEnv, statusOff: false });
    const out = plain(await run.plugin.getLyric(item));
    assert.equal(firstLine(out), `[00:00.00]♪ 时长匹配 (B站字幕失败 ${tag})`, branch);
    assert.ok(!JSON.stringify(out).includes(glyphSession), `${branch}: glyph session leaked`);
    assert.ok(!JSON.stringify(out).includes('secret='), `${branch}: raw error message leaked`);
    run.verify();
  }
});

test('known short codes stay allow-listed; out-of-range status and business code degrade', async () => {
  for (const [code, tag] of [['ECONNABORTED', 'ECONNABORTED'], ['ERR_NETWORK', 'ERR_NETWORK'],
    ['ETIMEDOUT', 'ETIMEDOUT'], ['econnreset', 'ECONNRESET']]) {
    const run = setup(call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') throw { code };
      return studioSource(call);
    }, { env: sessionEnv, statusOff: false });
    const out = plain(await run.plugin.getLyric(item));
    assert.equal(firstLine(out), `[00:00.00]♪ 时长匹配 (B站字幕失败 player:${tag})`, code);
    assert.ok(!JSON.stringify(out).includes(fakeSession), code);
    run.verify();
  }
  const oversizedCode = 1234567890123456;
  const cases = [
    ['out-of-range HTTP status', 'player:ERR', call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') throw { response: { status: 9999 } };
      return studioSource(call);
    }],
    ['oversized business code', 'player:bad_resp', call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2' || call.path === '/x/player/v2') return { status: 200, data: { code: oversizedCode } };
      return studioSource(call);
    }],
  ];
  for (const [name, tag, handler] of cases) {
    const run = setup(handler, { env: sessionEnv, statusOff: false });
    const out = plain(await run.plugin.getLyric(item));
    assert.equal(firstLine(out), `[00:00.00]♪ 时长匹配 (B站字幕失败 ${tag})`, name);
    assert.ok(!JSON.stringify(out).includes(String(oversizedCode)), `${name}: numeric token leaked`);
    run.verify();
  }
});

test('a failed first subtitle track falls through to a later usable track', async () => {
  const run = setup(call => {
    if (call.path.endsWith('GenWebTicket')) return ticket;
    if (call.path === '/x/player/wbi/v2') return player([track('zh-CN', 'first'), track('zh-CN', 'second')]);
    if (call.path === '/first.json') return { status: 500, data: { code: -404 } };
    if (call.path === '/second.json') return ok({ body: subtitles(0, 5) });
    return studioSource(call);
  }, { env: sessionEnv, statusOff: false });
  const out = plain(await run.plugin.getLyric(item));
  assert.equal(firstLine(out), '[00:00.00]♪ B站CC字幕 (zh-CN)');
  assert.deepEqual(run.calls.filter(call => call.url.hostname === 'aisubtitle.hdslb.com').map(call => call.path),
    ['/first.json', '/second.json']);
  assert.ok(out.rawLrc.includes('故事的小黄花'));
  assert.ok(!JSON.stringify(out).includes(fakeSession));
  run.verify();
});

test('successful empty or too-short subtitle bodies mean no subtitle, not a request failure', async () => {
  for (const [name, data] of [['empty', {}], ['short', { body: subtitles(0, 2) }]]) {
    const run = setup(call => {
      if (call.path.endsWith('GenWebTicket')) return ticket;
      if (call.path === '/x/player/wbi/v2') return player([track('zh-CN', 'empty')]);
      if (call.path === '/empty.json') return ok(data);
      return studioSource(call);
    }, { env: sessionEnv, statusOff: false });
    const out = plain(await run.plugin.getLyric(item));
    assert.equal(firstLine(out), '[00:00.00]♪ 时长匹配 (该视频无B站字幕)', name);
    assert.ok(!JSON.stringify(out).includes(fakeSession), name);
    run.verify();
  }
});
