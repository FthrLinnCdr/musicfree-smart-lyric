/*!
 * SPDX-License-Identifier: MIT
 *
 * MIT License
 *
 * Copyright (c) 2026 FthrLinnCdr
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
'use strict';
const lyricCore = (function (module) {
'use strict';

const axios = require('axios');
const cheerio = require('cheerio');

const VERSION = '0.2.1';
const VARIANT = /(?:^|[^a-z])(?:dj|live|cover|remix|mashup|sped\s*up|slowed)(?![a-z])|加速|降调|0\.[89]x|1\.[12]x|伴奏|纯音乐|卡拉ok|消音|现场|翻唱|串烧|鬼畜/i;
const HEADER_VARIANT = /(?:^|[^a-z])(?:dj|sped\s*up)(?![a-z])|加速|0\.[89]x|1\.[12]x|伴奏/i;
const UNKNOWN = '未知歌手';
const KUGOU = 'https://lyrics.kugou.com';
const NETEASE = 'https://music.163.com';
const LRCLIB = 'https://lrclib.net';
const LYRICSNET = 'https://lyrics.net.cn';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LYRICS_PATH = /^\/lyrics\/[A-Za-z0-9_-]+$/;
const ROUND_NOISE = /\b(?:live|cover|4k|60fps|hi[ -]?res|mv|feat\.?|ft\.?)\b|现场|翻唱|无损|完整版|纯享|官方|歌词版|动态歌词|高音质|吉他版|钢琴版|伴奏|人声|试听|修复|版/i;

function string(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function tidy(value) {
  return value.replace(/\s+/g, ' ').replace(/^[\s.,;:!?~·…，。；：！？、/\\-]+|[\s.,;:!?~·…，。；：！？、/\\-]+$/g, '');
}

function stripNoise(value) {
  return tidy(value
    .replace(/【[^】]*】|\[[^\]]*\]/g, ' ')
    .replace(/\([^()]*\)|（[^（）]*）/g, tag => ROUND_NOISE.test(tag) ? ' ' : tag)
    .replace(/\b(?:BV[0-9A-Za-z]{10}|av\d+)\b/gi, ' ')
    .replace(/\b(?:Official\s+MV|Hi[ -]?Res|60FPS|4K|Live|Cover)\b/gi, ' ')
    .replace(/(^|[\s,，/|_—–-])(?:现场修复版|无损音质|纯享版|完整版|现场版|歌词版|修复版|翻唱)(?=$|[\s.,，。!！/|_—–-])/g, '$1 ')
    .replace(/[—–|_]/g, ' - '));
}

function shortArtist(value) {
  const candidate = stripNoise(value);
  return candidate && Array.from(candidate).length <= 12 &&
    !/[-!?！？:：/《》]|UP主|主播|播客|电台|推荐|合集|第.+[期集]/.test(candidate)
    ? candidate : '';
}

function cleanQuery(rawQuery) {
  const input = string(rawQuery);
  let core = '';
  if (input) {
    const quoted = [...input.matchAll(/《([^《》]+)》/g)].find(match => {
      const length = Array.from(string(match[1])).length;
      return length >= 1 && length <= 30;
    });
    if (quoted) {
      const title = stripNoise(quoted[1]);
      const before = shortArtist(input.slice(0, quoted.index));
      const after = shortArtist(input.slice(quoted.index + quoted[0].length));
      core = title && (before ? `${before} ${title}` : after ? `${title} ${after}` : title);
    }
    if (!core) core = stripNoise(input);
  }
  const primaryQuery = tidy(Array.from(core).slice(0, 40).join(''));
  const parts = primaryQuery.split(/\s+-\s+/).map(tidy);
  // MusicFree commonly supplies artist - title; use the nonempty second segment.
  const fallbackQuery = parts.length === 2 && parts[0] && parts[1] ? parts[1] : '';
  return { primaryQuery, fallbackQuery };
}

function decodeBase64Utf8(base64Str) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const encoded = string(base64Str).replace(/\s+/g, '');
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return '';
  const input = encoded.replace(/=+$/, '');
  if (input.length % 4 === 1 || (encoded.includes('=') && encoded.length % 4 !== 0)) return '';

  const bytes = [];
  let pending = 0;
  let bits = 0;
  for (const char of input) {
    pending = (pending << 6) | alphabet.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(pending >> bits);
      pending &= (1 << bits) - 1;
    }
  }
  if (pending) return '';

  const decoded = [];
  for (let i = 0; i < bytes.length;) {
    const lead = bytes[i++];
    if (lead < 0x80) {
      decoded.push(String.fromCharCode(lead));
      continue;
    }
    const length = lead >= 0xc2 && lead <= 0xdf ? 2 :
      lead >= 0xe0 && lead <= 0xef ? 3 : lead >= 0xf0 && lead <= 0xf4 ? 4 : 0;
    if (!length || i + length - 1 > bytes.length) return '';
    let point = lead & (0x7f >> length);
    for (let j = 1; j < length; j++) {
      const byte = bytes[i++];
      if ((byte & 0xc0) !== 0x80) return '';
      point = (point << 6) | (byte & 0x3f);
    }
    const minimum = length === 2 ? 0x80 : length === 3 ? 0x800 : 0x10000;
    if (point < minimum || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return '';
    decoded.push(String.fromCodePoint(point));
  }
  return decoded.join('').replace(/^\uFEFF/, '');
}

async function get(url, params, headers) {
  const response = await axios.get(url, {
    params,
    headers: { 'User-Agent': BROWSER_UA, ...headers },
    timeout: 4500,
    withCredentials: false,
    maxRedirects: 0,
  });
  return response && response.status === 200 ? response.data : null;
}

const neteaseHeaders = { Referer: `${NETEASE}/` };
const lrclibHeaders = { 'User-Agent': `MusicFreeSmartLyric/${VERSION}` };

function keyPart(value) {
  const result = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : string(value);
  return result && !/[|\s]/.test(result) ? result : '';
}

function item(id, title, artist, album) {
  return { id, title: string(title), artist: string(artist) || UNKNOWN, album };
}

function select(list, limit, map) {
  if (!Array.isArray(list)) return [];
  const result = [];
  for (const value of list) {
    if (!value || typeof value !== 'object') continue;
    const candidate = map(value);
    if (!candidate || !candidate.title) continue;
    result.push(candidate);
    if (result.length === limit) break;
  }
  return result;
}

function positiveNumber(value) {
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function formatDuration(sec) {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

function rollingItem(id, title, artist, source, album, durationSec) {
  const tag = `[${source}·滚动${durationSec ? ` ${formatDuration(durationSec)}` : ''}]`;
  return {
    ...item(id, title, artist, string(album) ? `${tag} ${string(album)}` : tag),
    ...(durationSec ? { durationSec } : {}),
  };
}

async function searchKugou(keyword, targetDurationSec) {
  const data = await get(`${KUGOU}/search`, { ver: 1, man: 'yes', client: 'pc', keyword,
    duration: Math.round(positiveNumber(targetDurationSec) * 1000) });
  return select(data?.candidates, 6, row => {
    const id = keyPart(row.id);
    const accesskey = keyPart(row.accesskey);
    return id && accesskey ? rollingItem(`kugou|${id}|${accesskey}`, row.song, row.singer, '酷狗', row.album,
      Math.round(positiveNumber(row.duration) / 1000)) : null;
  });
}

async function searchNetease(s) {
  const data = await get(`${NETEASE}/api/search/get/web`, { s, type: 1, limit: 6 }, neteaseHeaders);
  return select(data?.result?.songs, 6, row => {
    const id = keyPart(row.id);
    const artists = Array.isArray(row.artists) ? row.artists.map(a => string(a?.name)).filter(Boolean).join('/') : '';
    return /^\d+$/.test(id) ? rollingItem(`netease|${id}`, row.name, artists, '网易云', row.album?.name ?? row.al?.name,
      Math.round((positiveNumber(row.duration) || positiveNumber(row.dt)) / 1000)) : null;
  });
}

async function searchLrclib(q) {
  const data = await get(`${LRCLIB}/api/search`, { q }, lrclibHeaders);
  return select(data, 5, row => {
    const id = keyPart(row.id);
    const synced = string(row.syncedLyrics);
    if (!/^\d+$/.test(id) || !synced) return null;
    return {
      ...rollingItem(`lrclib|${id}`, row.trackName, row.artistName, 'LRCLIB', row.albumName, Math.round(positiveNumber(row.duration))),
      _syncedLrc: row.syncedLyrics,
    };
  });
}

const NON_RESULTS = 'nav, header, footer, aside, [role="navigation"], .hot, .hot_list, .hot_search, .ranking, .breadcrumbs, .recommend, .recommendations';

async function searchLyricsNet(q) {
  const html = await get(`${LYRICSNET}/search/`, { q });
  if (typeof html !== 'string' || !html) return [];
  const $ = cheerio.load(html);
  const result = [];
  const seen = new Set();
  $('.index_main, main, [role="main"]').find('a[href^="/lyrics/"]').each((_, link) => {
    const node = $(link);
    const href = node.attr('href');
    if (!LYRICS_PATH.test(href) || seen.has(href) || node.closest(NON_RESULTS).length) return;
    const label = string(node.text());
    const split = label.lastIndexOf('-');
    const candidate = item(`lyricsnet|${href}`, split < 0 ? label : label.slice(0, split),
      split < 0 ? '' : label.slice(split + 1), '[歌词网·纯文本]');
    if (!candidate.title) return;
    seen.add(href);
    result.push(candidate);
    if (result.length === 6) return false;
  });
  return result;
}

const sources = [searchKugou, searchNetease, searchLrclib, searchLyricsNet];
const preference = { kugou: 2, netease: 2, lrclib: 0, lyricsnet: 0 };

function normalized(value) {
  return value.toLowerCase().replace(/[\s!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~，。；：！？、（）【】《》·–—]/g, '');
}

function proximity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (a.startsWith(b) || b.startsWith(a)) return 65;
  if (a.includes(b) || b.includes(a)) return 55;
  const left = new Set(a);
  const right = new Set(b);
  let common = 0;
  for (const char of left) if (right.has(char)) common++;
  return 60 * common / (left.size + right.size);
}

function sourceOf(candidate) {
  return candidate.id.split('|', 1)[0];
}

function durationScore(candidateSec, targetSec) {
  if (!candidateSec || !targetSec) return 0;
  const diff = Math.abs(candidateSec - targetSec);
  return diff <= 3 ? 25 : diff <= 8 ? 15 : diff <= 20 ? 5 : diff > 45 ? -20 : 0;
}

function sameSong(a, b) {
  return normalized(a.title) === normalized(b.title) && normalized(a.artist) === normalized(b.artist);
}

function metadataVariant(candidate) {
  return VARIANT.test(`${candidate.title} ${candidate.artist} ${candidate.album}`);
}

function rank(list, query, rawQuery, targetDurationSec, hiddenVariants) {
  const words = normalized(query);
  const asksForVariant = VARIANT.test(string(rawQuery));
  return list.map(candidate => {
    const title = normalized(candidate.title);
    const artist = normalized(candidate.artist);
    const wrongVersion = !asksForVariant && (hiddenVariants?.has(candidate.id) || metadataVariant(candidate));
    const score = Math.max(proximity(words, title), proximity(words, title + artist),
      proximity(words, artist + title)) + preference[sourceOf(candidate)] - (wrongVersion ? 35 : 0) +
      durationScore(candidate.durationSec, targetDurationSec);
    return { candidate, score };
  }).sort((a, b) => b.score - a.score).map(entry => entry.candidate);
}

function dedupe(list) {
  const seen = new Set();
  return list.filter(candidate => {
    const key = JSON.stringify([sourceOf(candidate), normalized(candidate.title) || candidate.title,
      normalized(candidate.artist) || candidate.artist]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function runSearch(query, includeText, targetDurationSec) {
  const result = await Promise.allSettled(sources.slice(0, includeText ? 4 : 3).map(source => source(query, targetDurationSec)));
  const values = result.map(outcome => outcome.status === 'fulfilled' ? outcome.value : []);
  return { rolling: values.slice(0, 3).flat(), text: values[3] || [] };
}

async function searchCandidates(rawQuery, targetDurationSec = 0, alias = '', verifyLeading = false) {
  targetDurationSec = positiveNumber(targetDurationSec);
  const { primaryQuery, fallbackQuery } = cleanQuery(rawQuery);
  const aliasQuery = cleanQuery(alias).primaryQuery;
  const first = primaryQuery || aliasQuery;
  if (!first) return { rolling: [], text: [] };
  const second = [fallbackQuery, aliasQuery].find(query => query && query !== first);
  let { rolling, text } = await runSearch(first, true, targetDurationSec);
  let rollingQuery = first;
  let textQuery = first;
  if (!rolling.length && second) {
    const fallback = await runSearch(second, !text.length, targetDurationSec);
    rolling = fallback.rolling;
    rollingQuery = second;
    if (!text.length) {
      text = fallback.text;
      textQuery = second;
    }
  }
  const intent = rawQuery || alias;
  let rankedRolling = rank(rolling, rollingQuery, intent, targetDurationSec);
  if (verifyLeading && !VARIANT.test(string(intent))) {
    const hidden = new Set();
    // Search metadata can disguise an exact-title DJ edit. Inspect at most two
    // leading Kugou rows and apply the same penalty before same-song deduplication.
    const leading = leadingCandidates(rankedRolling);
    for (const candidate of leading) {
      if (sourceOf(candidate) !== 'kugou') break;
      const { rawLrc } = await getLyric(candidate);
      if (!hasHiddenVariant(candidate, rawLrc, false)) break;
      hidden.add(candidate.id);
    }
    if (hidden.size) rankedRolling = rank(rolling, rollingQuery, intent, targetDurationSec, hidden);
    if (hidden.size === 2 && sameSong(leading[0], leading[1])) {
      // Two disguised copies for the same song make an unchecked third copy a
      // poor default. Prefer an exact title/artist from an independent source,
      // without claiming or removing any unchecked Kugou candidate as a variant.
      const first = rankedRolling.findIndex(row => sourceOf(row) === 'kugou' && sameSong(row, leading[0]));
      const alternate = rankedRolling.findIndex(row => sourceOf(row) !== 'kugou' && sameSong(row, leading[0]) && !metadataVariant(row));
      if (first >= 0 && alternate > first) rankedRolling.splice(first, 0, ...rankedRolling.splice(alternate, 1));
    }
  }
  return { rolling: rankedRolling, text: dedupe(rank(text, textQuery, intent, 0)) };
}

async function search(query, page, type) {
  if (type !== 'lyric' || page > 1) return { isEnd: true, data: [] };
  const { rolling, text } = await searchCandidates(query, 0, '', true);
  return { isEnd: true, data: [...dedupe(rolling), ...text] };
}

async function getLyric(musicItem) {
  try {
    const [source, id, accesskey, ...extra] = string(musicItem?.id).split('|');
    if (!id || extra.length) return { rawLrc: '' };
    if (source === 'kugou' && keyPart(id) === id && accesskey && keyPart(accesskey) === accesskey) {
      const data = await get(`${KUGOU}/download`, { ver: 1, client: 'pc', id, accesskey, fmt: 'lrc', charset: 'utf8' });
      return { rawLrc: decodeBase64Utf8(data?.content) };
    }
    if (accesskey !== undefined) return { rawLrc: '' };
    if (source === 'netease' && /^\d+$/.test(id)) {
      const data = await get(`${NETEASE}/api/song/lyric`, { id, lv: 1, tv: 1 }, neteaseHeaders);
      const rawLrc = string(data?.lrc?.lyric);
      const translation = string(data?.tlyric?.lyric);
      return translation ? { rawLrc, translation } : { rawLrc };
    }
    if (source === 'lrclib' && /^\d+$/.test(id)) {
      if (string(musicItem._syncedLrc)) return { rawLrc: musicItem._syncedLrc };
      const data = await get(`${LRCLIB}/api/get/${id}`, undefined, lrclibHeaders);
      return { rawLrc: string(data?.syncedLyrics) || string(data?.plainLyrics) };
    }
    if (source === 'lyricsnet' && LYRICS_PATH.test(id)) {
      const html = await get(`${LYRICSNET}${id}`);
      if (typeof html !== 'string' || !html) return { rawLrc: '' };
      const $ = cheerio.load(html);
      const lines = $('.lyrics_main > div').map((_, line) => {
        const copy = $(line).clone();
        copy.find('a, script, style, noscript, [hidden], [aria-hidden="true"]').remove();
        return copy.text().trim();
      }).get().filter(Boolean);
      return { rawLrc: lines.join('\n') };
    }
  } catch {
    // The player can continue normally when an upstream lyric is unavailable.
  }
  return { rawLrc: '' };
}

const TIMESTAMP = /\[(\d{2,}):([0-5]\d)\.(\d{2,3})\]/g;
const ANCHOR_PREFIX = /^(?:作[词詞曲]|[编編]曲|制作人?|製作人?|混音|[监監]制|母[带帶]|[录錄]音|和声|和聲|演唱|[词詞曲]\s*[:：]|(?:ti|ar|al|by)\s*[:：])/i;

function formatLrcTimestamp(sec) {
  const centis = Math.round(Math.max(0, sec) * 100);
  return `[${formatDuration(Math.floor(centis / 100))}.${String(centis % 100).padStart(2, '0')}]`;
}

function timeFromParts(minutes, seconds, fraction) {
  return Number(minutes) * 60 + Number(seconds) + Number(fraction) / (10 ** fraction.length);
}

function timedSubtitleLines(body) {
  if (!Array.isArray(body)) return [];
  return body.flatMap(row => {
    const from = row?.from;
    const timeSec = typeof from === 'number' || (typeof from === 'string' && from.trim()) ? Number(from) : NaN;
    const text = string(row?.content).replace(/\s+/g, ' ');
    return text && Number.isFinite(timeSec) ? [{ timeSec, text }] : [];
  }).sort((a, b) => a.timeSec - b.timeSec);
}

function subtitleBodyToLrc(body) {
  return timedSubtitleLines(body).map(({ timeSec, text }) => `${formatLrcTimestamp(timeSec)}${text}`).join('\n');
}

function parseLrcLines(rawLrc) {
  return rawLrc.split(/\r?\n/).flatMap(line => {
    const prefix = /^\s*((?:\[\d{2,}:[0-5]\d\.\d{2,3}\]\s*)+)/.exec(line);
    if (!prefix) return [];
    const text = line.slice(prefix[0].length).trim();
    if (!text || ANCHOR_PREFIX.test(text)) return [];
    return [...prefix[1].matchAll(TIMESTAMP)].map(([, m, s, f]) => ({ timeSec: timeFromParts(m, s, f), text }));
  });
}

function shiftLrcTimestamps(rawLrc, offsetSec) {
  return rawLrc.replace(TIMESTAMP, (_, m, s, f) => formatLrcTimestamp(timeFromParts(m, s, f) + offsetSec));
}

function tokens(text) {
  return Array.from(normalized(text).replace(/[“”‘’『』「」〈〉]/g, ''));
}

function grams(chars) {
  return chars.slice(1).map((char, i) => chars[i] + char);
}

function dice(left, right) {
  if (!left.length || !right.length) return 0;
  const budget = new Map();
  for (const token of left) budget.set(token, (budget.get(token) || 0) + 1);
  let hits = 0;
  for (const token of right) {
    if (!budget.get(token)) continue;
    hits++;
    budget.set(token, budget.get(token) - 1);
  }
  return 2 * hits / (left.length + right.length);
}

function prepareAnchor(row) {
  const chars = tokens(row.text);
  return { ...row, chars, grams: grams(chars) };
}

function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function calibrateLrcWithSubtitle(rawLrc, subtitleBody) {
  const originals = parseLrcLines(rawLrc).map(prepareAnchor).filter(row => row.chars.length >= 3);
  const subtitles = timedSubtitleLines(subtitleBody).map(prepareAnchor).filter(row => row.chars.length >= 2);
  const matches = [];
  originals.forEach((original, i) => {
    subtitles.forEach((subtitle, j) => {
      const delta = subtitle.timeSec - original.timeSec;
      if (Math.abs(delta) > 45) return;
      let score = dice(original.grams, subtitle.grams);
      if (Math.max(original.chars.length, subtitle.chars.length) <= 6) {
        score = Math.max(score, 0.8 * dice(original.chars, subtitle.chars));
      }
      if (score >= 0.45) matches.push({ i, j, delta, score });
    });
  });
  // Prefer stronger text matches, then the nearer repeat. Never count one subtitle twice.
  matches.sort((a, b) => b.score - a.score || Math.abs(a.delta) - Math.abs(b.delta));
  const usedOriginals = new Set();
  const usedSubtitles = new Set();
  const deltas = [];
  for (const { i, j, delta } of matches) {
    if (usedOriginals.has(i) || usedSubtitles.has(j)) continue;
    usedOriginals.add(i);
    usedSubtitles.add(j);
    deltas.push(delta);
  }
  const anchors = deltas.length;
  if (anchors < 4) return { mode: 'insufficient', anchors, lrc: rawLrc };
  const offsetSec = median(deltas);
  const madSec = median(deltas.map(delta => Math.abs(delta - offsetSec)));
  const stable = madSec <= 1.5 && Math.abs(offsetSec) <= 45;
  return { mode: stable ? 'calibrated' : 'unstable', offsetSec, madSec, anchors,
    lrc: stable ? shiftLrcTimestamps(rawLrc, offsetSec) : subtitleBodyToLrc(subtitleBody) };
}

function isRolling(rawLrc) {
  return /^\s*\[\d{2,}:[0-5]\d(?:[.:]\d+)?\]/m.test(rawLrc);
}

function leadingCandidates(candidates) {
  const seenIds = new Set();
  const top = [];
  for (const candidate of candidates) {
    if (seenIds.has(candidate.id)) continue;
    seenIds.add(candidate.id);
    top.push(candidate);
    if (top.length === 2) break;
  }
  return top;
}

function hasHiddenVariant(candidate, rawLrc, allowHeaderVariant) {
  return !allowHeaderVariant && sourceOf(candidate) === 'kugou' &&
    HEADER_VARIANT.test(rawLrc.split(/\r?\n/, 6).join('\n'));
}

async function fetchBestRollingLyric(candidates, rawQuery) {
  const allowHeaderVariant = HEADER_VARIANT.test(string(rawQuery));
  for (const candidate of leadingCandidates(candidates)) {
    const lyric = await getLyric(candidate);
    if (!isRolling(lyric.rawLrc) || hasHiddenVariant(candidate, lyric.rawLrc, allowHeaderVariant)) continue;
    return { candidate, lyric };
  }
  return null;
}

module.exports = {
  search,
  searchCandidates,
  getLyric,
  fetchBestRollingLyric,
  formatLrcTimestamp,
  subtitleBodyToLrc,
  parseLrcLines,
  shiftLrcTimestamps,
  calibrateLrcWithSubtitle,
};

return module.exports;
})({ exports: {} });
'use strict';

const { search, getLyric } = lyricCore;

module.exports = {
  platform: '智能歌词聚合',
  author: 'FthrLinnCdr',
  version: '0.2.1',
  srcUrl: 'https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/smart-lyric.js',
  cacheControl: 'no-cache',
  supportedSearchType: ['lyric'],
  search,
  getLyric,
};
