'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const axios = require('axios');
const cheerio = require('cheerio');

const dist = path.resolve(__dirname, '..', 'dist');
const archive = (process.env.MUSICFREE_ARCHIVE_DIR || '').trim();
const hosts = {
  'lyrics.kugou.com': 'kugou', 'music.163.com': 'netease', 'lrclib.net': 'lrclib',
  'lyrics.net.cn': 'lyricsnet', 'api.bilibili.com': 'bilibili',
};
const deps = ['cheerio', 'crypto-js', 'dayjs', 'he'];
const timeline = /(?:^|\n)\s*\[\d{2,}:\d{2}(?:[.:]\d+)?\]/;
const variant = /(?:^|[^a-z])(?:dj|live|cover|remix|mashup|sped\s*up|slowed)(?![a-z])|伴奏|加速|降调|现场|翻唱|纯音乐|消音|串烧|鬼畜|0\.[89]x|1\.[12]x/i;
const challenge = /captcha|access denied|just a moment|人机验证|访问验证|验证码|cf-chl-|请求被拦截/i;
const title = '晴天';
const artist = '周杰伦';

function load(filename, get) {
  const artifact = path.join(dist, filename);
  const bytes = fs.readFileSync(artifact);
  if (archive) assert.ok(bytes.equals(fs.readFileSync(path.join(archive, filename))), 'VM input differs from archive');
  const depsForPlugin = filename === 'smart-lyric.js' ? ['cheerio'] : deps;
  const mock = { get }; // No POST, session transport, or account variables in the live VM.
  mock.default = mock;
  const context = vm.createContext({
    module: { exports: {} }, Buffer: undefined, atob: undefined, TextDecoder: undefined, process: undefined,
    // Anonymous public-endpoint smoke: keep the new first-line status banner
    // out of the lyric assertions; status branches are covered by unit tests.
    env: { userVariables: { showSyncStatus: '0' } },
    require(name) {
      if (name === 'axios') return mock;
      assert.ok(depsForPlugin.includes(name));
      return require(name);
    },
  });
  new vm.Script(bytes.toString('utf8'), { filename: artifact }).runInContext(context);
  assert.equal(vm.runInContext('typeof Buffer + typeof atob + typeof TextDecoder + typeof process', context), 'undefined'.repeat(4));
  return context.module.exports;
}

function describe(source, pathname, data) {
  if (source === 'lyricsnet' && typeof data === 'string') {
    const $ = cheerio.load(data);
    const block = $(pathname === '/search/' ? '.index_main, main, [role="main"]' : '.lyrics_main');
    const count = block.find(pathname === '/search/' ? 'a[href^="/lyrics/"]' : '> div').length;
    const empty = block.text().includes('暂无内容');
    const htmlTitle = $('title').first().text().trim().slice(0, 80);
    const challenged = challenge.test(htmlTitle) || /cf-chl-|\/captcha\b|<form[^>]*captcha/i.test(data);
    return { shape: Boolean(block.length && (count || empty) && !challenged), count, empty, htmlTitle, challenged };
  }
  if (typeof data === 'string') {
    return { shape: false, chars: data.length, challenged: challenge.test(data.slice(0, 800)),
      htmlTitle: cheerio.load(data)('title').first().text().trim().slice(0, 80) };
  }
  if (source === 'bilibili') return { shape: data?.code === 0 && Boolean(data?.data), upstreamCode: data?.code,
    ...(data?.code !== 0 ? { message: typeof data?.message === 'string' ? data.message.slice(0, 100) : undefined } : {}),
    ...(pathname.endsWith('/type') ? { count: data?.data?.result?.length } : {}) };
  if (pathname === '/search') return { shape: Array.isArray(data?.candidates), count: data?.candidates?.length, upstreamCode: data?.status };
  if (pathname === '/api/search/get/web') return { shape: data?.code === 200 && Boolean(data?.result), count: data?.result?.songs?.length ?? 0, upstreamCode: data?.code };
  if (pathname === '/api/search') return { shape: Array.isArray(data), count: data?.length };
  if (pathname === '/download') return { shape: typeof data?.content === 'string', contentChars: data?.content?.length, upstreamCode: data?.status };
  if (pathname === '/api/song/lyric') return { shape: data?.code === 200 && Boolean(data?.lrc || data?.nolyric), contentChars: data?.lrc?.lyric?.length, upstreamCode: data?.code };
  return { shape: typeof data?.syncedLyrics === 'string' || typeof data?.plainLyrics === 'string',
    contentChars: data?.syncedLyrics?.length ?? data?.plainLyrics?.length };
}

function findMatchedDuration(observed, rawLrc) {
  if (!rawLrc) return undefined;
  const dataAt = pathname => observed.find(call => call.pathname === pathname)?.data;
  for (const { pathname, data, params } of observed) {
    if (pathname === '/download' && typeof data?.content === 'string' &&
        Buffer.from(data.content, 'base64').toString('utf8').replace(/^\uFEFF/, '') === rawLrc) {
      const song = dataAt('/search')?.candidates?.find(row => String(row.id) === String(params.id) && row.accesskey === params.accesskey);
      if (song?.duration) return Math.round(Number(song.duration) / 1000);
    }
    if (pathname === '/api/song/lyric' && data?.lrc?.lyric?.trim() === rawLrc) {
      const song = dataAt('/api/search/get/web')?.result?.songs?.find(row => String(row.id) === String(params.id));
      if (song?.duration || song?.dt) return Math.round(Number(song.duration || song.dt) / 1000);
    }
    if (pathname === '/api/search' && Array.isArray(data)) {
      const song = data.find(row => row?.syncedLyrics === rawLrc);
      if (song?.duration) return Math.round(Number(song.duration));
    }
  }
  return undefined;
}

test('final sandbox entries: rolling lyrics, exact Bilibili duration, legacy search, and lyrics.net.cn fallback', { timeout: 45000 }, async () => {
  console.log(`Sandbox inputs: ${path.join(dist, 'smart-lyric.js')}, ${path.join(dist, 'bilibili-sync.js')}`);
  const unavailable = new Set();
  const observed = [];
  const errors = [];
  const abort = new AbortController();
  const stop = () => {
    assert.ok(unavailable.size <= 2, `r1 stop condition: more than two public lyric sources unavailable (${[...unavailable].join(', ')})`);
    assert.deepEqual(errors, [], 'Unexpected request escaped the public smoke allowlist');
  };

  async function liveGet(url, options = {}) {
    if (abort.signal.aborted) throw new Error('r1 stop condition reached');
    const parsed = new URL(url);
    const source = hosts[parsed.hostname];
    const pathname = parsed.pathname;
    try {
      assert.equal(parsed.protocol, 'https:');
      assert.ok(source);
      const cookie = Object.entries(options.headers || {}).find(([key]) => key.toLowerCase() === 'cookie')?.[1];
      if (source !== 'bilibili') {
        assert.equal(options.timeout, 4500);
        assert.equal(cookie, undefined);
      } else if (pathname === '/x/web-interface/search/type') {
        // The original plugin generates an anonymous buvid cookie, not a user session.
        assert.match(cookie, /^buvid3=[^;]*;buvid4=[^;]*$/);
      } else {
        assert.ok(['/x/frontend/finger/spi', '/x/web-interface/view'].includes(pathname));
        assert.equal(cookie, undefined);
      }
    } catch (error) { errors.push(error); throw error; }
    let response;
    const entry = { source, pathname };
    const observation = { ...entry, params: options.params };
    observed.push(observation);
    try {
      response = await axios.get(url, { ...options, timeout: 4500, maxRedirects: 0, withCredentials: false,
        signal: abort.signal, validateStatus: () => true });
      observation.data = response.data;
      const detail = describe(source, pathname, response.data);
      const failed = response.status !== 200 || !detail.shape;
      console.log(JSON.stringify({ ...entry, status: response.status, ...detail }));
      if (source !== 'bilibili' && failed && !abort.signal.aborted) unavailable.add(source);
    } catch (error) {
      console.log(JSON.stringify({ ...entry, error: error.code || error.name, status: error.response?.status }));
      if (source !== 'bilibili' && !abort.signal.aborted) unavailable.add(source);
      throw error;
    } finally {
      if (unavailable.size > 2) abort.abort();
    }
    return response;
  }

  const failures = [];
  const smart = load('smart-lyric.js', liveGet);
  const bili = load('bilibili-sync.js', liveGet);
  const results = await smart.search(`${title} ${artist}`, 1, 'lyric');
  stop();
  const first = results.data[0];
  const smartLyric = first ? await smart.getLyric({ id: first.id }) : { rawLrc: '' };
  stop();
  const smartRolling = timeline.test(smartLyric.rawLrc);
  const smartHeaderVariant = variant.test(smartLyric.rawLrc.split(/\r?\n/, 6).join('\n'));
  console.log(JSON.stringify({ smartTop: first ? { title: first.title, artist: first.artist, album: first.album,
    durationSec: first.durationSec, idOnlyRolling: smartRolling, headerVariant: smartHeaderVariant } : null }));
  if (!first || !first.title.includes(title) || !first.artist.includes(artist) ||
      variant.test(`${first.title} ${first.artist} ${first.album}`) ||
      !/·滚动 \d{2,}:\d{2}\]/.test(first.album) || !first.durationSec || !smartRolling || smartHeaderVariant) {
    failures.push('Smart top result is not a timed, non-variant rolling candidate');
  }

  // Independent known studio length; no client identifiers needed to exercise anonymous exact-duration routing.
  const beforeExact = observed.length;
  const exact = await bili.getLyric({ title: `${title} ${artist}`, duration: 269 });
  stop();
  const exactGets = observed.slice(beforeExact);
  const sentDuration = exactGets.find(entry => entry.source === 'kugou' && entry.pathname === '/search')?.params?.duration;
  const nonVariantRolling = timeline.test(exact.rawLrc) && !variant.test(exact.rawLrc.split(/\r?\n/, 6).join('\n'));
  const matchedSec = findMatchedDuration(exactGets, exact.rawLrc);
  console.log(JSON.stringify({ biliExact: { sentDuration, matchedSec, nonVariantRolling, lines: exact.rawLrc ? exact.rawLrc.split('\n').length : 0 } }));
  if (sentDuration !== 269000 || !nonVariantRolling || !matchedSec || Math.abs(matchedSec - 269) > 8) {
    failures.push('Bilibili anonymous exact-duration LRC did not verify');
  }

  // Inject rolling unavailability locally; lyrics.net.cn calls below remain real.
  const textOnly = load('bilibili-sync.js', (url, config) => {
    if (new URL(url).hostname === 'lyrics.net.cn') return liveGet(url, config);
    return Promise.reject(Object.assign(new Error('offline rolling source injection'), { code: 'ECONNABORTED' }));
  });
  const text = (await textOnly.getLyric({ title, duration: 269 })).rawLrc;
  stop();
  const textOK = Boolean(text && !timeline.test(text) && text.split('\n').length >= 3 &&
    !/查看歌词解读|返回顶部|歌词收录登记|建议与反馈|<a\b|<script\b|Copyright|浙ICP备/i.test(text));
  console.log(JSON.stringify({ lyricsnetPlainFallback: textOK, lines: text ? text.split('\n').length : 0 }));
  if (!textOK) failures.push('lyrics.net.cn plain-text fallback did not verify');

  try {
    const legacy = await bili.search(`${title} ${artist}`, 1, 'music');
    console.log(JSON.stringify({ biliLegacySearch: legacy?.data?.length ?? 0 }));
    if (!legacy?.data?.some(row => row.id && row.bvid && row.title.includes(title))) failures.push('Original Bilibili search did not return a matching video');
  } catch (error) {
    console.log(JSON.stringify({ biliLegacySearchError: error.name }));
    failures.push('Original Bilibili search failed; see public HTTP/upstream observations above');
  }
  stop();
  assert.deepEqual(failures, []);
});
