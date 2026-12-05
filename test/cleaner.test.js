'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test, before } = require('node:test');
const cheerio = require('cheerio');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist', 'smart-lyric.js');
const archive = (process.env.MUSICFREE_ARCHIVE_DIR || '').trim();
const SMART_URL = 'https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/smart-lyric.js';
const BILI_URL = 'https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/bilibili-sync.js';
const source = fs.readFileSync(dist, 'utf8');

before(() => {
  console.log(`Sandbox input: ${dist}`);
  if (archive) {
    for (const file of ['smart-lyric.js', 'bilibili-sync.js', 'plugins.json']) {
      assert.deepEqual(fs.readFileSync(path.join(root, 'dist', file)), fs.readFileSync(path.join(archive, file)));
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(archive, 'plugins.json'), 'utf8')), {
      plugins: [
        { name: '智能歌词聚合', url: SMART_URL, version: '0.2.1' },
        { name: 'bilibili', url: BILI_URL, version: '0.3.4-sync' },
      ],
    });
  }
});

const SOURCE_NAMES = ['kugou', 'netease', 'lrclib', 'lyricsnet'];
const EMPTY = { isEnd: true, data: [] };
const ids = result => Array.from(result.data, row => row.id);
const plain = value => JSON.parse(JSON.stringify(value));
const ok = data => ({ status: 200, data });
const lyric = '[00:01.00]示例歌词';
const searchHtml = `<main class="index_main">
  <nav><a href="/lyrics/9">导航-无效</a></nav>
  <div class="hot_list"><a href="/lyrics/10">热榜-无效</a></div>
  <a href="https://example.com/lyrics/20">外链-无效</a>
  <a href="/lyrics/11">远方-归途-某歌手</a>
  <a href="/lyrics/11">重复-某歌手</a>
  <a href="/lyrics/12">晴天-周杰伦</a><a href="/lyrics/13">无歌手</a>
  <a href="/lyrics/14">晴天-周杰伦</a>
  </main><footer><a href="/lyrics/19">页脚-无效</a></footer>`;

function setup(handler = () => ok(null)) {
  const calls = [];
  const context = vm.createContext({
    module: { exports: {} }, Buffer: undefined, atob: undefined, TextDecoder: undefined, process: undefined,
    require(name) {
      if (name === 'cheerio') return cheerio;
      if (name !== 'axios') throw new Error(`Forbidden import: ${name}`);
      return {
        async get(url, options) {
          const sources = {
            'lyrics.kugou.com': 'kugou', 'music.163.com': 'netease', 'lrclib.net': 'lrclib', 'lyrics.net.cn': 'lyricsnet',
          };
          const parsed = new URL(url);
          assert.equal(parsed.protocol, 'https:');
          assert.ok(sources[parsed.hostname]);
          assert.equal(options.timeout, 4500);
          assert.equal(options.withCredentials, false);
          assert.equal(options.maxRedirects, 0);
          assert.match(options.headers['User-Agent'], /^(?:Mozilla\/|MusicFreeSmartLyric\/0\.2\.1$)/);
          if (parsed.hostname === 'music.163.com') assert.equal(options.headers.Referer, 'https://music.163.com/');
          const params = options.params || {};
          const call = { source: sources[parsed.hostname], path: parsed.pathname, params,
            q: params.keyword ?? params.s ?? params.q };
          calls.push(call);
          return handler(call);
        },
      };
    },
  });
  new vm.Script(source, { filename: dist }).runInContext(context);
  assert.equal(vm.runInContext('typeof Buffer + typeof atob + typeof TextDecoder + typeof process', context), 'undefined'.repeat(4));
  return { plugin: context.module.exports, calls };
}

function rolling(call, title, artist = '歌手') {
  switch (call.source) {
    case 'kugou': return ok({ candidates: [{ id: 4, accesskey: 'k', song: title, singer: artist }] });
    case 'netease': return ok({ result: { songs: [{ id: 5, name: title, artists: [{ name: artist }], album: { name: '专辑' } }] } });
    case 'lrclib': return ok([{ id: 6, trackName: title, artistName: artist, syncedLyrics: lyric }]);
    default: return ok('');
  }
}

test('CommonJS metadata, unsupported types, pagination and empty inputs', async () => {
  const { plugin, calls } = setup();
  const { platform, author, version, srcUrl, cacheControl, supportedSearchType } = plugin;
  assert.deepEqual(plain({ platform, author, version, srcUrl, cacheControl, supportedSearchType }), {
    platform: '智能歌词聚合', author: 'FthrLinnCdr', version: '0.2.1', srcUrl: SMART_URL, cacheControl: 'no-cache', supportedSearchType: ['lyric'],
  });
  for (const args of [['晴天', 1, 'music'], ['晴天', 2, 'lyric'], ['晴天', 1], ['  ', 1, 'lyric'], [123, 1, 'lyric'], ['【音乐】 BV1ab411c7DD Live', 1, 'lyric']]) {
    assert.deepEqual(plain(await plugin.search(...args)), EMPTY);
  }
  assert.equal(calls.length, 0);
});

test('book-title and short artist, tags and ids, separators, whitespace and 40-character cap', async () => {
  const cases = [
    ['【Hi-Res 4K】周杰伦《晴天》Live 现场修复版', '周杰伦 晴天'],
    ['《归途》 某歌手（歌词版）', '归途 某歌手'],
    ['  《A  Song》 [UP主] (feat. 演唱者)  ', 'A Song'],
    ['歌名 (Live) （翻唱版）[封面] 4K 60FPS Hi-Res Official MV BV1ab411c7DD av123 纯享版', '歌名'],
    ['！歌名（序曲）  Cover _ 歌手…', '歌名（序曲） - 歌手'],
    ['  歌手  —  歌名  ！', '歌手 - 歌名'],
    ['播客'.repeat(22) + '第十一期', '播客'.repeat(20)],
    ['🎙'.repeat(42), '🎙'.repeat(40)],
  ];
  for (const [input, expected] of cases) {
    const { plugin, calls } = setup(call => rolling(call, '结果'));
    await plugin.search(input, 1, 'lyric');
    const searches = calls.filter(call => call.path !== '/download');
    assert.deepEqual(searches.map(c => c.source), SOURCE_NAMES, input);
    assert.deepEqual(searches.map(c => c.q), Array(4).fill(expected), input);
  }
});

test('four sources start concurrently; timed-out source does not discard good results', { timeout: 1500 }, async () => {
  const gates = new Map();
  const { plugin, calls } = setup(call => new Promise((resolve, reject) => gates.set(call.source, { resolve, reject })));
  const result = plugin.search('晴天', 1, 'lyric');
  assert.deepEqual(calls.map(c => c.source), SOURCE_NAMES);
  gates.get('kugou').reject(Object.assign(new Error('simulated timeout'), { code: 'ECONNABORTED' }));
  gates.get('netease').resolve(rolling({ source: 'netease' }, '晴天'));
  gates.get('lrclib').resolve({ status: 503, data: [{ id: 123, trackName: 'bad', syncedLyrics: lyric }] });
  gates.get('lyricsnet').resolve(ok(searchHtml));
  assert.deepEqual(ids(await result), ['netease|5', 'lyricsnet|/lyrics/12', 'lyricsnet|/lyrics/11', 'lyricsnet|/lyrics/13']);
});

test('relative relevance, source bias, real metadata, per-source deduplication and text last', async () => {
  const { plugin } = setup(call => {
    if (call.source === 'kugou') return ok({ candidates: [
      { id: 1, song: '无效' }, { id: 2, accesskey: 'a', song: '晴天娃娃', singer: '吴青峰' },
      { id: 3, accesskey: 'b', song: '晴天娃娃', singer: '吴青峰' },
    ] });
    if (call.source === 'lrclib') return ok([
      { id: 9, trackName: '未同步', plainLyrics: 'plain' }, { id: 10, trackName: '晴天', artistName: '周杰伦', syncedLyrics: lyric },
    ]);
    if (call.source === 'lyricsnet') return ok(searchHtml);
    return ok({ result: { songs: [{ id: 5, name: '晴天', artists: [{ name: '周杰伦' }, null], album: { name: '叶惠美' } }] } });
  });
  const result = await plugin.search('晴天', 1, 'lyric');
  assert.deepEqual(ids(result), ['netease|5', 'lrclib|10', 'kugou|2|a', 'lyricsnet|/lyrics/12', 'lyricsnet|/lyrics/11', 'lyricsnet|/lyrics/13']);
  assert.deepEqual(plain(result.data[0]), { id: 'netease|5', title: '晴天', artist: '周杰伦', album: '[网易云·滚动] 叶惠美' });
  assert.equal(result.data[1]._syncedLrc, lyric);
  assert.equal(result.data[4].title, '远方-归途');
  assert.equal(result.data[5].artist, '未知歌手');
});

test('variant in candidate title, artist or album ranks below original; explicit DJ/Live is not penalized', async () => {
  for (const [variant, field] of [['DJ', 'name'], ['加速', 'artist'], ['伴奏', 'album'], ['Live', 'name'],
    ['0.8x', 'album'], ['Sped Up', 'album'], ['Remix', 'album'], ['Cover', 'artist']]) {
    const { plugin } = setup(({ source }) => source !== 'netease' ? ok([]) : ok({ result: { songs: [
      { id: 1, name: field === 'name' ? `晴天 ${variant}` : '晴天',
        artists: [{ name: field === 'artist' ? `周杰伦 ${variant}` : '周杰伦' }],
        album: { name: field === 'album' ? `叶惠美 ${variant}` : '叶惠美' } },
      { id: 2, name: '晴天', artists: [{ name: '周杰伦' }], album: { name: '叶惠美' } },
    ] } }));
    assert.equal((await plugin.search('晴天 周杰伦', 1, 'lyric')).data[0].id, 'netease|2', variant);
    if (variant === 'DJ') {
      assert.equal((await plugin.search('晴天 DJ', 1, 'lyric')).data[0].id, 'netease|1');
    }
  }
  const { plugin } = setup(({ source }) => source !== 'netease' ? ok([]) : ok({ result: { songs: [
    { id: 1, name: '晴天', album: { name: 'Live' } }, { id: 2, name: '晴天' },
  ] } }));
  assert.equal((await plugin.search('晴天 Live', 1, 'lyric')).data[0].id, 'netease|1');
});

test('leading Kugou ID-only LRC check demotes a disguised edit before same-title deduplication', async () => {
  for (const explicit of [false, true]) {
    const { plugin, calls } = setup(call => {
      if (call.source !== 'kugou') return ok(null);
      if (call.path === '/search') return ok({ candidates: [1, 2, 3].map(id => ({ id, accesskey: 'key',
        song: explicit ? '晴天 DJ' : '晴天', singer: '周杰伦', duration: id === 1 ? 116000 : 269000 })) });
      const raw = call.params.id === '1' ? `[ti:晴天 (DJ 小样)]\n${lyric}` : `[ti:晴天]\n${lyric}`;
      return ok({ content: Buffer.from(raw, 'utf8').toString('base64') });
    });
    const result = await plugin.search(explicit ? '晴天 DJ' : '晴天 周杰伦', 1, 'lyric');
    assert.deepEqual(ids(result), [explicit ? 'kugou|1|key' : 'kugou|2|key']);
    assert.deepEqual(calls.filter(call => call.path === '/download').map(call => call.params.id), explicit ? [] : ['1', '2']);
    if (!explicit) assert.equal(result.data[0].album, '[酷狗·滚动 04:29]');
  }
});

test('two hidden DJ copies favor an independently matched song over an unchecked third copy', async () => {
  const { plugin, calls } = setup(({ source, path }) => {
    if (source === 'kugou' && path === '/search') return ok({ candidates: [1, 2, 3].map(id => ({
      id, accesskey: 'key', song: '晴天', singer: '周杰伦', duration: (110 + id) * 1000,
    })) });
    if (source === 'kugou') return ok({ content: Buffer.from(`[ti:晴天 (DJ)]\n${lyric}`, 'utf8').toString('base64') });
    if (source === 'netease') return ok({ result: { songs: [{ id: 4, name: '晴天', artists: [{ name: '周杰伦' }], duration: 269000 }] } });
    return ok(null);
  });
  assert.deepEqual(ids(await plugin.search('晴天 周杰伦', 1, 'lyric')), ['netease|4', 'kugou|3|key']);
  assert.deepEqual(calls.filter(call => call.path === '/download').map(call => call.params.id), ['1', '2']);
});

test('duration is rounded from source units and missing values keep the old album tag', async () => {
  const { plugin, calls } = setup(({ source }) => {
    if (source === 'kugou') return ok({ candidates: [{ id: 1, accesskey: 'a', song: '晴天', duration: '268890' }] });
    if (source === 'netease') return ok({ result: { songs: [{ id: 2, name: '晴天', dt: 269320, album: { name: '叶惠美' } },
      { id: 3, name: '另一首', duration: -9000 }] } });
    if (source === 'lrclib') return ok([{ id: 4, trackName: '晴天', duration: '269.4', syncedLyrics: lyric }]);
    return ok('');
  });
  const rows = (await plugin.search('晴天', 1, 'lyric')).data;
  const byId = id => rows.find(row => row.id === id);
  assert.deepEqual(['kugou|1|a', 'netease|2', 'lrclib|4'].map(id => byId(id).durationSec), [269, 269, 269]);
  assert.equal(byId('kugou|1|a').album, '[酷狗·滚动 04:29]');
  assert.equal(byId('netease|2').album, '[网易云·滚动 04:29] 叶惠美');
  assert.equal(byId('lrclib|4').album, '[LRCLIB·滚动 04:29]');
  assert.equal(byId('netease|3').album, '[网易云·滚动]');
  assert.equal(byId('netease|3').durationSec, undefined);
  assert.equal(calls[0].params.duration, 0);
});

test('valid results are capped at 6/6/5/6 per source', async () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: `Song ${i}`, accesskey: `key${i}` }));
  const { plugin } = setup(({ source }) => {
    if (source === 'kugou') return ok({ candidates: [{ id: 99 }, ...rows.map(r => ({ ...r, song: r.name }))] });
    if (source === 'netease') return ok({ result: { songs: rows } });
    if (source === 'lrclib') return ok(rows.map(r => ({ ...r, trackName: r.name, syncedLyrics: lyric })));
    return ok(`<div class="index_main">${rows.map(r => `<a href="/lyrics/${r.id}">${r.name}-Artist</a>`).join('')}</div>`);
  });
  const keys = ids(await plugin.search('Song', 1, 'lyric'));
  assert.deepEqual(SOURCE_NAMES.map(s => keys.filter(id => id.startsWith(`${s}|`)).length), [6, 6, 5, 6]);
});

test('fallback retries only the rolling sources if the initial text result exists', async () => {
  const { plugin, calls } = setup(call => call.source === 'lyricsnet' ? ok(searchHtml) :
    call.q === '晴天' ? rolling(call, '晴天', '周杰伦') : ok({ candidates: 'invalid', result: null }));
  const result = await plugin.search('周杰伦 - 晴天', 1, 'lyric');
  assert.deepEqual(calls.filter(call => call.path !== '/download').map(c => [c.source, c.q]), [
    ...SOURCE_NAMES.map(s => [s, '周杰伦 - 晴天']), ...SOURCE_NAMES.slice(0, 3).map(s => [s, '晴天']),
  ]);
  assert.ok(result.data[0].id.startsWith('kugou|') || result.data[0].id.startsWith('netease|'));
  assert.equal(result.data[3].album, '[歌词网·纯文本]');
});

test('all empty initially: retry all four once, text-only fallback leads, malformed sources stay empty', async () => {
  const { plugin, calls } = setup(call => call.source === 'lyricsnet' && call.q === '晴天' ? ok(searchHtml) : ok('changed response'));
  const result = await plugin.search('周杰伦 - 晴天', 1, 'lyric');
  assert.deepEqual(calls.map(c => c.q), [...Array(4).fill('周杰伦 - 晴天'), ...Array(4).fill('晴天')]);
  assert.equal(result.data[0].id, 'lyricsnet|/lyrics/12');
  const failed = setup(() => { throw new Error('offline'); });
  assert.deepEqual(plain(await failed.plugin.search('歌手 - 歌名', 1, 'lyric')), EMPTY);
  assert.equal(failed.calls.length, 8);
  const noFallback = setup();
  assert.deepEqual(plain(await noFallback.plugin.search('单段', 1, 'lyric')), EMPTY);
  assert.equal(noFallback.calls.length, 4);
});

test('no host Base64 helpers: Kugou id-only route decodes UTF-8, strips BOM and rejects invalid data', async () => {
  const raw = '[00:01.23]歌词夜曲🎶\n[00:02.00]第二行';
  const unicode = Buffer.from(`\uFEFF${raw}`, 'utf8').toString('base64');
  for (const data of [unicode, unicode.replace(/=+$/, ''), unicode.replace(/^.{8}/, '$&\r\n')]) {
    const { plugin, calls } = setup(() => ok({ content: data }));
    assert.deepEqual(plain(await plugin.getLyric({ id: 'kugou|42|server-key' })), { rawLrc: raw });
    assert.deepEqual(plain(calls[0].params), { ver: 1, client: 'pc', id: '42', accesskey: 'server-key', fmt: 'lrc', charset: 'utf8' });
    assert.equal(calls[0].path, '/download');
  }
  for (const content of ['A', 'Zm=8', '!==', 'wK8=', '8A==']) {
    const { plugin } = setup(() => ok({ content }));
    assert.deepEqual(plain(await plugin.getLyric({ id: 'kugou|42|key' })), { rawLrc: '' });
  }
});

test('clone just IDs into fresh instances: Netease translation, LRCLIB fast path and on-demand plain fallback', async () => {
  const searched = setup(call => rolling(call, '晴天'));
  const { data } = await searched.plugin.search('晴天', 1, 'lyric');
  const lrc = data.find(row => row.id === 'lrclib|6');
  const netease = data.find(row => row.id === 'netease|5');
  assert.deepEqual(plain(await searched.plugin.getLyric(lrc)), { rawLrc: lyric });
  assert.equal(searched.calls.filter(call => call.path !== '/download').length, 4);
  const translations = setup(() => ok({ lrc: { lyric }, tlyric: { lyric: '[00:01.00]translation' } }));
  assert.deepEqual(plain(await translations.plugin.getLyric({ id: netease.id })), { rawLrc: lyric, translation: '[00:01.00]translation' });
  assert.equal(translations.calls[0].path, '/api/song/lyric');
  assert.deepEqual(plain(translations.calls[0].params), { id: '5', lv: 1, tv: 1 });
  const noTranslation = setup(() => ok({ lrc: { lyric }, tlyric: { lyric: '  ' } }));
  assert.deepEqual(plain(await noTranslation.plugin.getLyric({ id: netease.id })), { rawLrc: lyric });
  const restored = setup(() => ok({ syncedLyrics: lyric, plainLyrics: 'plain' }));
  assert.deepEqual(plain(await restored.plugin.getLyric({ id: lrc.id })), { rawLrc: lyric });
  assert.equal(restored.calls[0].path, '/api/get/6');
  const plainOnly = setup(() => ok({ syncedLyrics: ' ', plainLyrics: '纯文本' }));
  assert.deepEqual(plain(await plainOnly.plugin.getLyric({ id: lrc.id })), { rawLrc: '纯文本' });
});

test('text id-only route filters links, scripts, metadata outside the lyric body and blank lines', async () => {
  const { plugin, calls } = setup(() => ok(`<header>导航</header><div class="lyrics_main">
    <div> 第一句 <a href="/interpretation/123">查看歌词解读</a></div><div>　</div>
    <div><a href="/lyrics/42">推荐</a></div><div><script>tracking()</script><b>第二句</b></div>
    <div><span hidden>勿显示</span></div></div><footer>页脚</footer>`));
  assert.deepEqual(plain(await plugin.getLyric({ id: 'lyricsnet|/lyrics/123' })), { rawLrc: '第一句\n第二句' });
  assert.equal(calls[0].path, '/lyrics/123');
});

test('malformed IDs, non-200 and errors produce an empty lyric', async () => {
  const { plugin, calls } = setup(() => { throw new Error('should not call an upstream'); });
  for (const value of [null, {}, { id: 1 }, { id: 'kugou|2' }, { id: 'netease|5|more' }, { id: 'lrclib|x', _syncedLrc: lyric }, { id: 'lyricsnet|/lyrics/1?query=yes' }, { id: 'lyricsnet|//example.com/' }]) {
    assert.deepEqual(plain(await plugin.getLyric(value)), { rawLrc: '' });
  }
  assert.equal(calls.length, 0);
  for (const handler of [() => { throw new Error('timeout'); }, () => ({ status: 503, data: { lrc: { lyric } } }), () => ok(null)]) {
    assert.deepEqual(plain(await setup(handler).plugin.getLyric({ id: 'netease|5' })), { rawLrc: '' });
  }
});
