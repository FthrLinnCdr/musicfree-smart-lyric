/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Based on MusicFreePlugins Bilibili v0.3.0 by 猫头猫 (maotoumao) and upstream contributors.
 * Upstream copyright retained. Bilibili Sync modifications: Copyright (c) 2026 FthrLinnCdr.
 * Modified 2026-12-05 for the v0.3.4-sync distribution: lyric matching, subtitle sync and scoped transport integration.
 * Modified 2026-12-23 for v0.3.5-sync: optional playback loudness and true peak metadata.
 * The combined plugin is licensed under GNU GPL version 3, without warranty.
 * GPL license: https://github.com/FthrLinnCdr/musicfree-smart-lyric/blob/main/LICENSES/GPL-3.0-only.txt
 * Corresponding source and build instructions: https://github.com/FthrLinnCdr/musicfree-smart-lyric/tree/main/corresponding-source/bilibili
 *
 * MIT notice for the shared lyric core (separately available under MIT):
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
const syncAddon = (function (module) {
'use strict';

const axios = require('axios');
const API = 'https://api.bilibili.com';
const REFERER = 'https://www.bilibili.com/';
const ORIGIN = 'https://www.bilibili.com';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const TIMEOUT = 8000;
const PLAYER_WBI = '/x/player/wbi/v2';
const PLAYER = '/x/player/v2';
const DENIED = new Set([-101, -102, -111, -352, -401, -403, -412, -509]);
const STATUS_OFF = new Set(['0', 'false', 'off', 'no', '关闭']);

function boundedAxios() {
  // Only the new lyric route uses this instance of the vendored helpers.
  return { default: {
    get: (url, options) => axios.get(url, { ...options, timeout: TIMEOUT, withCredentials: false, maxRedirects: 0 }),
    post: (url, data, options) => axios.post(url, data, { ...options, timeout: TIMEOUT, withCredentials: false, maxRedirects: 0 }),
  } };
}

function cleanSession(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return '';
  const token = value.trim().replace(/^SESSDATA\s*=\s*/i, '').split(';', 1)[0].trim();
  return /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]+$/.test(token) ? token : '';
}

async function readUserVars() {
  let rawSessdata = '';
  let showSyncStatus;
  if (typeof env !== 'undefined' && env) {
    try {
      if (typeof env.getUserVariables === 'function') {
        const variables = await env.getUserVariables();
        if (variables?.sessdata != null) rawSessdata = variables.sessdata;
        if (variables?.showSyncStatus != null) showSyncStatus = variables.showSyncStatus;
      }
    } catch { /* Old hosts may expose only the property. */ }
    try {
      if (rawSessdata === '' && env.userVariables?.sessdata != null) rawSessdata = env.userVariables.sessdata;
      if (showSyncStatus == null && env.userVariables?.showSyncStatus != null) showSyncStatus = env.userVariables.showSyncStatus;
    } catch { /* The host may not expose the property. */ }
  }
  return { rawSessdata, showSyncStatus };
}

function isStatusEnabled(value) {
  return !STATUS_OFF.has(String(value == null ? '' : value).trim().toLowerCase());
}

function jsonData(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

function subtitleUrl(value) {
  if (typeof value !== 'string') return '';
  const url = value.startsWith('//') ? `https:${value}` : value;
  return /^https:\/\/(?:[a-z0-9-]+\.)+(?:hdslb\.com|bilibili\.com|bilivideo\.com)\/[^\\\s]*$/i.test(url) ? url : '';
}

function orderedSubtitles(subtitles) {
  if (!Array.isArray(subtitles)) return [];
  return subtitles.map(row => {
    const lan = typeof row?.lan === 'string' ? row.lan : '';
    const url = subtitleUrl(row?.subtitle_url);
    if (!lan || !url) return null;
    const isAI = /^ai-/i.test(lan);
    const preferred = isAI ? /^ai-zh(?:-|$)/i.test(lan) : /^zh-(?:cn|hans|hant)$/i.test(lan);
    return { kind: isAI ? 'ai' : 'cc', lan, url, priority: (isAI ? 2 : 0) + (preferred ? 0 : 1) };
  }).filter(Boolean).sort((a, b) => a.priority - b.priority);
}

// Only a fixed vocabulary may reach the status line. No response body, no
// header, no session fragment can be interpolated into a diagnosis. A glyph-
// legal session token must never be rendered, even uppercased.
const KNOWN_SHORT_CODES = new Set([
  'ECONNABORTED', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ESOCKETTIMEDOUT',
  'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EPROTO',
  'ERR_NETWORK', 'ERR_BAD_REQUEST', 'ERR_BAD_RESPONSE', 'ERR_CANCELED',
]);
const STANDARD_ERROR_NAMES = new Set([
  'Error', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError',
  'TypeError', 'URIError', 'AggregateError',
]);
const BUSINESS_CODE_LIMIT = 100000;

// Read primitives only. No String()/Number() coercion: an arbitrary object
// value on an error must never be stringified into a status line.
function safeHttpStatus(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value < 600 ? value : 0;
}

function safeBusinessCode(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= -BUSINESS_CODE_LIMIT && value <= BUSINESS_CODE_LIMIT ? value : null;
}

function deniedDetail(response) {
  if (!response) return '';
  if (response.data?.data?.need_login_subtitle === true) return 'need_login';
  const code = safeBusinessCode(response.data?.code);
  if (code !== null && DENIED.has(code)) return `code=${code}`;
  const status = safeHttpStatus(response.status);
  if (status >= 300 && status < 500) return `HTTP ${status}`;
  return '';
}

// 5xx is a server/transport failure, never an explicit denial. Keep it out of
// the sanitized denial tags so the status line can say "request failed".
function serverError(response) {
  return safeHttpStatus(response?.status) >= 500;
}

// Never read err.message, request headers, response bodies or any other
// untrusted error field: a session value could be embedded in any of them.
function shortErrorTag(err) {
  const code = err?.code;
  if (typeof code === 'string' && KNOWN_SHORT_CODES.has(code.toUpperCase())) return code.toUpperCase();
  const status = safeHttpStatus(err?.response?.status);
  if (status) return `HTTP ${status}`;
  const name = err?.name;
  if (typeof name === 'string' && STANDARD_ERROR_NAMES.has(name)) return name;
  return 'ERR';
}

// A non-denied player response still failed: reduce it to a short tag only.
function playerFailureTag(response) {
  const status = safeHttpStatus(response?.status);
  if (status && status !== 200) return `HTTP ${status}`;
  const code = safeBusinessCode(response?.data?.code);
  if (code !== null) return `code=${code}`;
  return 'bad_resp';
}

function result(subtitle, reason, detail) {
  return detail ? { subtitle, reason, detail } : { subtitle, reason };
}

async function fetchBiliSubtitle(bvid, aid, cid, wbiSigner, core, rawSessdata) {
  const raw = rawSessdata == null ? '' : String(rawSessdata);
  if (!raw.trim()) return result(null, 'no_sessdata');
  const sessdata = cleanSession(raw);
  if (!sessdata) return result(null, 'invalid_sessdata');
  if (!cid || !(bvid || aid)) return result(null, 'no_cid');
  const params = { ...(bvid ? { bvid } : { aid }), cid };
  // Only these two fixed HTTPS player endpoints receive the session value.
  const headers = {
    Cookie: `SESSDATA=${sessdata}`,
    Referer: REFERER,
    Origin: ORIGIN,
    'User-Agent': BROWSER_UA,
    Accept: 'application/json, text/plain, */*',
  };
  const officialGet = async (path, query) => {
    const res = await axios.get(`${API}${path}`, {
      params: query,
      headers,
      timeout: TIMEOUT,
      withCredentials: false,
      maxRedirects: 0,
      validateStatus: () => true,
    });
    return res ? { status: res.status, data: jsonData(res.data) } : null;
  };
  const downloadGet = async url => {
    const res = await axios.get(url, {
      headers: { Referer: REFERER, 'User-Agent': BROWSER_UA },
      timeout: TIMEOUT,
      withCredentials: false,
      validateStatus: () => true,
    });
    return res ? { status: res.status, data: jsonData(res.data) } : null;
  };
  try {
    let signed;
    try {
      const withTime = { ...params, wts: Math.floor(Date.now() / 1000) };
      const w_rid = await wbiSigner(withTime);
      if (w_rid) signed = { ...withTime, w_rid };
    } catch { /* The documented unsigned player API is the compatibility fallback. */ }
    let response;
    try {
      response = signed ? await officialGet(PLAYER_WBI, signed) : null;
    } catch (err) {
      return result(null, 'network_err', `player:${shortErrorTag(err)}`);
    }
    if (serverError(response)) return result(null, 'network_err', `player:HTTP ${Number(response.status)}`);
    let detail = deniedDetail(response);
    if (detail) return result(null, 'denied', detail);
    if (!response || response.status !== 200 || response.data?.code !== 0) {
      try {
        response = await officialGet(PLAYER, params);
      } catch (err) {
        return result(null, 'network_err', `player:${shortErrorTag(err)}`);
      }
      if (serverError(response)) return result(null, 'network_err', `player:HTTP ${Number(response.status)}`);
      detail = deniedDetail(response);
      if (detail) return result(null, 'denied', detail);
    }
    // Only a successful official response can establish "no subtitle"; a
    // failed player request (5xx, timeout, transport error) is request failure.
    if (response?.status !== 200 || response.data?.code !== 0) {
      return result(null, 'network_err', `player:${playerFailureTag(response)}`);
    }
    let downloadError = false;
    let lastSubTag = '';
    for (const track of orderedSubtitles(response.data?.data?.subtitle?.subtitles)) {
      try {
        const file = await downloadGet(track.url);
        // A failed download is not an empty track: keep trying the remaining
        // whitelisted tracks and only decide after all of them are known.
        if (file?.status !== 200) {
          downloadError = true;
          const status = Number(file?.status);
          lastSubTag = Number.isFinite(status) ? `HTTP ${status}` : 'ERR';
          continue;
        }
        const body = Array.isArray(file.data?.body) ? file.data.body : [];
        const lrc = core.subtitleBodyToLrc(body);
        if (lrc && lrc.split('\n').length >= (track.kind === 'cc' ? 5 : 3)) {
          return result({ kind: track.kind, lan: track.lan, body, lrc }, 'ok');
        }
      } catch (err) {
        downloadError = true;
        lastSubTag = shortErrorTag(err);
        /* Next track; downloads stay anonymous. */
      }
    }
    // A successful but empty/short body is still "no subtitle"; only failed
    // downloads with no usable track count as a request failure.
    return result(null, downloadError ? 'network_err' : 'no_subtitle',
      downloadError ? `sub:${lastSubTag || 'ERR'}` : '');
  } catch {
    return result(null, 'network_err', 'player:ERR');
  }
}

function sourceLabel(candidate) {
  const source = String(candidate?.id ?? '').split('|', 1)[0];
  if (source === 'kugou') return '酷狗';
  if (source === 'netease') return '网易云';
  if (source === 'lrclib') return 'LRCLIB';
  return source || '其他来源';
}

function fallbackLabel(reason, detail) {
  switch (reason) {
    case 'no_sessdata': return '时长匹配 (未填SESSDATA)';
    case 'invalid_sessdata': return '时长匹配 (SESSDATA格式异常)';
    case 'no_cid': return '时长匹配 (缺视频CID)';
    case 'denied': return `时长匹配 (SESSDATA失效/被拒${detail ? ` ${detail}` : ''})`;
    case 'no_subtitle': return '时长匹配 (该视频无B站字幕)';
    case 'network_err': return `时长匹配 (B站字幕失败${detail ? ` ${detail}` : ''})`;
    default: return '时长匹配';
  }
}

function prependStatus(lyricObj, label, showStatus) {
  if (showStatus !== true || !label) return lyricObj;
  if (!lyricObj || typeof lyricObj.rawLrc !== 'string' || !lyricObj.rawLrc) return lyricObj;
  return { ...lyricObj, rawLrc: `[00:00.00]♪ ${label}\n${lyricObj.rawLrc}` };
}

function positive(value) {
  const n = typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function matchLyric(core, title, alias, duration) {
  const { rolling, text } = await core.searchCandidates(title, duration, alias);
  return { rolling: await core.fetchBestRollingLyric(rolling, title || alias), text };
}

async function loudnessEnabled() {
  if (typeof env === 'undefined' || !env) return true;
  try {
    const value = (await env.getUserVariables?.())?.enableLoudness;
    if (value != null) return isStatusEnabled(value);
  } catch { /* Try the legacy property. */ }
  try { return isStatusEnabled(env.userVariables?.enableLoudness); }
  catch { return true; }
}

function withLoudness(source, volume) {
  const i = volume?.measured_i;
  const tp = volume?.measured_tp;
  if (Number.isFinite(i) && i >= -60 && i < 0) source.loudness = i;
  if (Number.isFinite(tp) && tp >= -60 && tp <= 6) source.peak = tp;
  return source;
}

function enhance(official, helpers, core, getMeasuredSource) {
  return {
    ...official,
    version: '0.3.5-sync',
    srcUrl: 'https://fastly.jsdelivr.net/gh/FthrLinnCdr/musicfree-smart-lyric@main/dist/bilibili-sync.js',
    userVariables: [
      {
        key: 'sessdata',
        name: 'B站 SESSDATA（可选，用于读取视频 CC/AI 字幕自动校准偏移）',
        hint: '仅在本机插件设置填写。浏览器登录 bilibili.com 后在 Cookie 中复制 SESSDATA 值；不填也能按视频时长匹配歌词。',
      },
      {
        key: 'showSyncStatus',
        name: '歌词首行显示同步状态（默认开启，填 0 关闭）',
        hint: '开启后在歌词第 1 行提示「B站AI校准 +6.5s / B站CC字幕 / SESSDATA失效 / 该视频无B站字幕 / B站字幕失败」等，确认生效后填 0 即可关闭。',
      },
      {
        key: 'enableLoudness',
        name: 'B站响度数据透传（默认开启，填 0 关闭）',
        hint: '提供响度和真峰值。仅当播放器支持按曲目均衡时才会调音量。填 0、false、off、no 或关闭可恢复原播放逻辑。',
      },
    ],
    async getMediaSource(musicItem, quality) {
      if (!(await loudnessEnabled())) return official.getMediaSource(musicItem, quality);
      return getMeasuredSource(musicItem, quality);
    },
    async getLyric(musicItem) {
      const { bvid, aid, title, alias } = musicItem || {};
      let cid = positive(musicItem?.cid);
      let duration = positive(musicItem?.duration);
      if ((!cid || !duration) && (bvid || aid)) {
        try {
          const view = (await helpers.getCid(bvid, aid))?.data;
          const pages = Array.isArray(view?.pages) ? view.pages : [];
          cid ||= positive(view?.cid) || positive(pages[0]?.cid);
          const page = pages.find(entry => positive(entry?.cid) === cid);
          duration ||= positive(page?.duration) || (pages.length <= 1 ? positive(view?.duration) : 0);
        } catch { /* Exact metadata is optional; title matching remains available. */ }
      }
      const { rawSessdata, showSyncStatus } = await readUserVars();
      const showStatus = isStatusEnabled(showSyncStatus);
      const [a, b] = await Promise.allSettled([
        matchLyric(core, title, alias, duration),
        fetchBiliSubtitle(bvid, aid, cid, helpers.getRid, core, rawSessdata),
      ]);
      const match = a.status === 'fulfilled' ? a.value : null;
      const rolling = match?.rolling;
      const subtitleResult = b.status === 'fulfilled' ? b.value : result(null, 'network_err');
      const subtitle = subtitleResult.subtitle;
      let lyric = null;
      let label = '';
      if (subtitle?.kind === 'cc') {
        lyric = { rawLrc: subtitle.lrc };
        label = `B站CC字幕 (${subtitle.lan})`;
      } else if (subtitle?.kind === 'ai') {
        if (!rolling) {
          lyric = { rawLrc: subtitle.lrc };
          label = 'B站AI字幕直出 (无原版词)';
        } else {
          const { lyric: original, candidate } = rolling;
          const calibration = core.calibrateLrcWithSubtitle(original.rawLrc, subtitle.body);
          if (calibration.mode === 'calibrated') {
            lyric = {
              rawLrc: calibration.lrc,
              ...(original.translation ? { translation: core.shiftLrcTimestamps(original.translation, calibration.offsetSec) } : {}),
            };
            const offsetSec = calibration.offsetSec;
            label = `B站AI校准 ${offsetSec >= 0 ? '+' : ''}${offsetSec.toFixed(1)}s (${sourceLabel(candidate)})`;
          } else if (calibration.mode === 'unstable') {
            lyric = { rawLrc: calibration.lrc };
            label = 'B站AI字幕直出 (变速/漂移)';
          } else if (duration && candidate.durationSec && Math.abs(candidate.durationSec - duration) <= 8) {
            lyric = original;
            label = '时长匹配 (AI校准锚点不足，保留原版)';
          } else {
            lyric = { rawLrc: subtitle.lrc };
            label = 'B站AI字幕直出 (无原版词)';
          }
        }
      }
      if (!lyric) {
        label = fallbackLabel(subtitleResult.reason, subtitleResult.detail);
        if (rolling) {
          lyric = rolling.lyric;
        } else {
          for (const candidate of match?.text || []) {
            const candidateLyric = await core.getLyric(candidate);
            if (candidateLyric.rawLrc) { lyric = candidateLyric; label = '纯文本兜底 (lyrics.net.cn)'; break; }
          }
          if (!lyric) { lyric = { rawLrc: '' }; label = '纯文本兜底 (lyrics.net.cn)'; }
        }
      }
      return prependStatus(lyric, label, showStatus);
    },
  };
}

module.exports = { enhance, boundedAxios, withLoudness };

return module.exports;
})({ exports: {} });

function loadBilibili(scopedAxios) {
const module = { exports: {} };
const exports = module.exports;
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = scopedAxios || require("axios");
const dayjs = require("dayjs");
const he = require("he");
const CryptoJs = require("crypto-js");
const { load } = require("cheerio");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36";
const headers = {
    "user-agent": UA,
    accept: "*/*",
    "accept-encoding": "gzip, deflate, br",
    "accept-language": "zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
};
let cookie = null;
async function getCookie() {
    if (!cookie) {
        cookie = (await axios_1.default.get("https://api.bilibili.com/x/frontend/finger/spi", {
            headers: { "User-Agent": UA },
        })).data.data;
    }
    return cookie;
}
function getCookieString() {
    if (!cookie)
        return "";
    return `buvid3=${cookie.b_3};buvid4=${cookie.b_4}`;
}
async function getCid(bvid, aid) {
    const params = bvid ? { bvid } : { aid };
    const cidRes = (await axios_1.default.get("https://api.bilibili.com/x/web-interface/view", {
        headers,
        params,
    })).data;
    return cidRes;
}
function durationToSec(duration) {
    if (typeof duration === "number") {
        return duration;
    }
    if (typeof duration === "string") {
        const dur = duration.split(":");
        return dur.reduce(function (prev, curr) {
            return 60 * prev + +curr;
        }, 0);
    }
    return 0;
}
const searchHeaders = {
    "user-agent": UA,
    accept: "application/json, text/plain, */*",
    "accept-encoding": "gzip, deflate, br",
    origin: "https://search.bilibili.com",
    "sec-fetch-site": "same-site",
    "sec-fetch-mode": "cors",
    "sec-fetch-dest": "empty",
    referer: "https://search.bilibili.com/",
    "accept-language": "zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6",
};
const pageSize = 20;
async function searchBase(keyword, page, searchType) {
    await getCookie();
    const params = {
        context: "",
        page,
        order: "",
        page_size: pageSize,
        keyword,
        duration: "",
        tids_1: "",
        tids_2: "",
        __refresh__: true,
        _extra: "",
        highlight: 1,
        single_column: 0,
        platform: "pc",
        from_source: "",
        search_type: searchType,
        dynamic_offset: 0,
    };
    const res = (await axios_1.default.get("https://api.bilibili.com/x/web-interface/search/type", {
        headers: Object.assign(Object.assign({}, searchHeaders), { cookie: getCookieString() }),
        params,
    })).data;
    return res.data;
}
async function getFavoriteList(id) {
    const result = [];
    const pageSize = 20;
    let page = 1;
    while (true) {
        try {
            const { data: { data: { medias, has_more }, }, } = await axios_1.default.get("https://api.bilibili.com/x/v3/fav/resource/list", {
                params: {
                    media_id: id,
                    platform: "web",
                    ps: pageSize,
                    pn: page,
                },
            });
            result.push(...medias);
            if (!has_more) {
                break;
            }
            page += 1;
        }
        catch (error) {
            console.warn(error);
            break;
        }
    }
    return result;
}
function formatMedia(result) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k;
    const title = he.decode((_b = (_a = result.title) === null || _a === void 0 ? void 0 : _a.replace(/(\<em(.*?)\>)|(\<\/em\>)/g, "")) !== null && _b !== void 0 ? _b : "");
    return {
        id: (_d = (_c = result.cid) !== null && _c !== void 0 ? _c : result.bvid) !== null && _d !== void 0 ? _d : result.aid,
        aid: result.aid,
        bvid: result.bvid,
        artist: (_e = result.author) !== null && _e !== void 0 ? _e : (_f = result.owner) === null || _f === void 0 ? void 0 : _f.name,
        title,
        alias: (_g = title.match(/《(.+?)》/)) === null || _g === void 0 ? void 0 : _g[1],
        album: (_h = result.bvid) !== null && _h !== void 0 ? _h : result.aid,
        artwork: ((_j = result.pic) === null || _j === void 0 ? void 0 : _j.startsWith("//"))
            ? "http:".concat(result.pic)
            : result.pic,
        duration: durationToSec(result.duration),
        tags: (_k = result.tag) === null || _k === void 0 ? void 0 : _k.split(","),
        date: dayjs.unix(result.pubdate || result.created).format("YYYY-MM-DD"),
    };
}
async function searchAlbum(keyword, page) {
    const resultData = await searchBase(keyword, page, "video");
    const albums = resultData.result.map(formatMedia);
    return {
        isEnd: resultData.numResults <= page * pageSize,
        data: albums,
    };
}
async function searchArtist(keyword, page) {
    const resultData = await searchBase(keyword, page, "bili_user");
    const artists = resultData.result.map((result) => {
        var _a;
        return ({
            name: result.uname,
            id: result.mid,
            fans: result.fans,
            description: result.usign,
            avatar: ((_a = result.upic) === null || _a === void 0 ? void 0 : _a.startsWith("//"))
                ? `https://${result.upic}`
                : result.upic,
            worksNum: result.videos,
        });
    });
    return {
        isEnd: resultData.numResults <= page * pageSize,
        data: artists,
    };
}
function getMixinKey(e) {
    var t = [];
    return ([
        46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5,
        49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55,
        40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57,
        62, 11, 36, 20, 34, 44, 52,
    ].forEach(function (r) {
        e.charAt(r) && t.push(e.charAt(r));
    }),
        t.join("").slice(0, 32));
}
function hmacSha256(key, message) {
    const hmac = CryptoJs.HmacSHA256(message, key);
    return hmac.toString(CryptoJs.enc.Hex);
}
async function getBiliTicket(csrf) {
    const ts = Math.floor(Date.now() / 1000);
    const hexSign = hmacSha256('XgwSnGZ1p', `ts${ts}`);
    const url = 'https://api.bilibili.com/bapis/bilibili.api.ticket.v1.Ticket/GenWebTicket';
    try {
        const response = await axios_1.default.post(url, null, {
            params: {
                key_id: 'ec02',
                hexsign: hexSign,
                'context[ts]': ts,
                csrf: csrf || ''
            },
            headers: {
                'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/115.0'
            }
        });
        const data = await response.data;
        return data.data;
    }
    catch (e) {
        throw e;
    }
}
let img, sub, syncedTime;
async function getWBIKeys() {
    if (img && sub && syncedTime && syncedTime.getDate() === (new Date()).getDate()) {
        return {
            img,
            sub
        };
    }
    else {
        const data = await getBiliTicket('');
        img = data.nav.img;
        img = img.slice(img.lastIndexOf('/') + 1, img.lastIndexOf('.'));
        sub = data.nav.sub;
        sub = sub.slice(sub.lastIndexOf('/') + 1, sub.lastIndexOf('.'));
        syncedTime = new Date();
        return {
            img,
            sub
        };
    }
}
async function getRid(params) {
    const wbiKeys = await getWBIKeys();
    const npi = wbiKeys.img + wbiKeys.sub;
    const o = getMixinKey(npi);
    const l = Object.keys(params).sort();
    let c = [];
    for (let d = 0, u = /[!'\(\)*]/g; d < l.length; ++d) {
        let [h, p] = [l[d], params[l[d]]];
        p && "string" == typeof p && (p = p.replace(u, "")),
            null != p &&
                c.push("".concat(encodeURIComponent(h), "=").concat(encodeURIComponent(p)));
    }
    const f = c.join("&");
    const w_rid = CryptoJs.MD5(f + o).toString();
    return w_rid;
}
let w_webid;
let w_webid_date;
async function getWWebId(id) {
    if (w_webid && w_webid_date && (Date.now() - w_webid_date.getTime() < 1000 * 60 * 60)) {
        return w_webid;
    }
    const html = (await axios_1.default.get("https://space.bilibili.com/" + id, {
        headers: {
            "user-agent": UA,
        }
    })).data;
    const $ = load(html);
    const content = $("#__RENDER_DATA__").text();
    const jsonContent = JSON.parse(decodeURIComponent(content));
    w_webid = jsonContent.access_id;
    w_webid_date = new Date();
    return w_webid;
}
async function getArtistWorks(artistItem, page, type) {
    const queryHeaders = {
        "user-agent": UA,
        accept: "*/*",
        "accept-encoding": "gzip, deflate, br, zstd",
        origin: "https://space.bilibili.com",
        "sec-fetch-site": "same-site",
        "sec-fetch-mode": "cors",
        "sec-fetch-dest": "empty",
        referer: `https://space.bilibili.com/${artistItem.id}/video`,
    };
    await getCookie();
    const now = Math.round(Date.now() / 1e3);
    const params = {
        mid: artistItem.id,
        ps: 30,
        tid: 0,
        pn: page,
        web_location: 1550101,
        order_avoided: true,
        order: "pubdate",
        keyword: "",
        platform: "web",
        dm_img_list: "[]",
        dm_img_str: "V2ViR0wgMS4wIChPcGVuR0wgRVMgMi4wIENocm9taXVtKQ",
        dm_cover_img_str: "QU5HTEUgKE5WSURJQSwgTlZJRElBIEdlRm9yY2UgR1RYIDE2NTAgKDB4MDAwMDFGOTEpIERpcmVjdDNEMTEgdnNfNV8wIHBzXzVfMCwgRDNEMTEpR29vZ2xlIEluYy4gKE5WSURJQS",
        dm_img_inter: '{"ds":[],"wh":[0,0,0],"of":[0,0,0]}',
        wts: now.toString(),
    };
    const w_rid = await getRid(params);
    const res = (await axios_1.default.get("https://api.bilibili.com/x/space/wbi/arc/search", {
        headers: Object.assign(Object.assign({}, queryHeaders), { cookie: getCookieString() }),
        params: Object.assign(Object.assign({}, params), { w_rid }),
    })).data;
    const resultData = res.data;
    const albums = resultData.list.vlist.map(formatMedia);
    return {
        isEnd: resultData.page.pn * resultData.page.ps >= resultData.page.count,
        data: albums,
    };
}
async function getMediaSource(musicItem, quality) {
    var _a, _b, _c, _d, _e, _f;
    let cid = musicItem.cid;
    if (!cid) {
        cid = (await getCid(musicItem.bvid, musicItem.aid)).data.cid;
    }
    const _params = musicItem.bvid
        ? {
            bvid: musicItem.bvid,
        }
        : {
            aid: musicItem.aid,
        };
    const res = (await axios_1.default.get("https://api.bilibili.com/x/player/playurl", {
        headers: headers,
        params: Object.assign(Object.assign({}, _params), { cid: cid, fnval: 16 }),
    })).data;
    let url;
    if (res.data.dash) {
        const audios = res.data.dash.audio;
        audios.sort((a, b) => a.bandwidth - b.bandwidth);
        const len = audios.length;
        switch (quality) {
            case "low":
                url = (_a = audios[0]) === null || _a === void 0 ? void 0 : _a.baseUrl;
                break;
            case "standard":
                url = (_b = audios[Math.min(1, len - 1)]) === null || _b === void 0 ? void 0 : _b.baseUrl;
                break;
            case "high":
                url = (_c = audios[Math.min(2, len - 1)]) === null || _c === void 0 ? void 0 : _c.baseUrl;
                break;
            case "super":
                url = (_d = audios[len - 1]) === null || _d === void 0 ? void 0 : _d.baseUrl;
                break;
        }
        if (!url) {
            url = (_e = audios[len - 1]) === null || _e === void 0 ? void 0 : _e.baseUrl;
        }
    }
    else {
        url = res.data.durl[0].url;
    }
    const hostUrl = url.substring(url.indexOf("/") + 2);
    const _headers = {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/89.0.4389.90 Safari/537.36 Edg/89.0.774.63",
        accept: "*/*",
        host: hostUrl.substring(0, hostUrl.indexOf("/")),
        "accept-encoding": "gzip, deflate, br",
        connection: "keep-alive",
        referer: "https://www.bilibili.com/video/".concat((_f = (musicItem.bvid !== null && musicItem.bvid !== undefined
            ? musicItem.bvid
            : musicItem.aid)) !== null && _f !== void 0 ? _f : ""),
    };
    return {
        url: url,
        headers: _headers,
    };
}
async function getTopLists() {
    await getCookie();
    const precious = {
        title: "入站必刷",
        data: [
            {
                id: "popular/precious?page_size=100&page=1",
                title: "入站必刷",
                coverImg: "https://s1.hdslb.com/bfs/static/jinkela/popular/assets/icon_history.png",
            },
        ],
    };
    const weekly = {
        title: "每周必看",
        data: [],
    };
    const weeklyRes = await axios_1.default.get("https://api.bilibili.com/x/web-interface/popular/series/list", {
        headers: Object.assign(Object.assign({}, headers), { cookie: getCookieString() }),
    });
    weekly.data = weeklyRes.data.data.list.slice(0, 8).map((e) => ({
        id: `popular/series/one?number=${e.number}`,
        title: e.subject,
        description: e.name,
        coverImg: "https://s1.hdslb.com/bfs/static/jinkela/popular/assets/icon_weekly.png",
    }));
    const boardKeys = [
        {
            id: "ranking/v2?rid=0&type=all",
            title: "全站",
        },
        {
            id: "ranking/v2?rid=3&type=all",
            title: "音乐",
        },
        {
            id: "ranking/v2?rid=1&type=all",
            title: "动画",
        },
        {
            id: "ranking/v2?rid=119&type=all",
            title: "鬼畜",
        },
        {
            id: "ranking/v2?rid=168&type=all",
            title: "国创相关",
        },
        {
            id: "ranking/v2?rid=129&type=all",
            title: "舞蹈",
        },
        {
            id: "ranking/v2?rid=4&type=all",
            title: "游戏",
        },
        {
            id: "ranking/v2?rid=36&type=all",
            title: "知识",
        },
        {
            id: "ranking/v2?rid=188&type=all",
            title: "科技",
        },
        {
            id: "ranking/v2?rid=234&type=all",
            title: "运动",
        },
        {
            id: "ranking/v2?rid=223&type=all",
            title: "汽车",
        },
        {
            id: "ranking/v2?rid=160&type=all",
            title: "生活",
        },
        {
            id: "ranking/v2?rid=211&type=all",
            title: "美食",
        },
        {
            id: "ranking/v2?rid=217&type=all",
            title: "动物圈",
        },
        {
            id: "ranking/v2?rid=155&type=all",
            title: "时尚",
        },
        {
            id: "ranking/v2?rid=5&type=all",
            title: "娱乐",
        },
        {
            id: "ranking/v2?rid=181&type=all",
            title: "影视",
        },
        {
            id: "ranking/v2?rid=0&type=origin",
            title: "原创",
        },
        {
            id: "ranking/v2?rid=0&type=rookie",
            title: "新人",
        },
    ];
    const board = {
        title: "排行榜",
        data: boardKeys.map((_) => (Object.assign(Object.assign({}, _), { coverImg: "https://s1.hdslb.com/bfs/static/jinkela/popular/assets/icon_rank.png" }))),
    };
    return [weekly, precious, board];
}
async function getTopListDetail(topListItem) {
    var _a;
    await getCookie();
    const res = await axios_1.default.get(`https://api.bilibili.com/x/web-interface/${topListItem.id}`, {
        headers: Object.assign(Object.assign({}, headers), { referer: "https://www.bilibili.com/", cookie: getCookieString() }),
    });
    return Object.assign(Object.assign({}, topListItem), { musicList: (((_a = res.data.data) === null || _a === void 0 ? void 0 : _a.list) || []).map(formatMedia) });
}
async function importMusicSheet(urlLike) {
    var _a, _b, _c, _d;
    let id;
    if (!id) {
        id = (_a = urlLike.match(/^\s*(\d+)\s*$/)) === null || _a === void 0 ? void 0 : _a[1];
    }
    if (!id) {
        id = (_b = urlLike.match(/^(?:.*)fid=(\d+).*$/)) === null || _b === void 0 ? void 0 : _b[1];
    }
    if (!id) {
        id = (_c = urlLike.match(/\/playlist\/pl(\d+)/i)) === null || _c === void 0 ? void 0 : _c[1];
    }
    if (!id) {
        id = (_d = urlLike.match(/\/list\/ml(\d+)/i)) === null || _d === void 0 ? void 0 : _d[1];
    }
    if (!id) {
        return;
    }
    const musicSheet = await getFavoriteList(id);
    return musicSheet.map((_) => {
        var _a, _b;
        return ({
            id: _.id,
            aid: _.aid,
            bvid: _.bvid,
            artwork: _.cover,
            title: _.title,
            artist: (_a = _.upper) === null || _a === void 0 ? void 0 : _a.name,
            album: (_b = _.bvid) !== null && _b !== void 0 ? _b : _.aid,
            duration: durationToSec(_.duration),
        });
    });
}
function formatComment(item) {
    var _a, _b, _c, _d, _e;
    return {
        id: item.rpid,
        nickName: (_a = item.member) === null || _a === void 0 ? void 0 : _a.uname,
        avatar: (_b = item.member) === null || _b === void 0 ? void 0 : _b.avatar,
        comment: (_c = item.content) === null || _c === void 0 ? void 0 : _c.message,
        like: item.like,
        createAt: item.ctime * 1000,
        location: ((_e = (_d = item.reply_control) === null || _d === void 0 ? void 0 : _d.location) === null || _e === void 0 ? void 0 : _e.startsWith("IP属地：")) ? item.reply_control.location.slice(5) : undefined
    };
}
async function getMusicComments(musicItem) {
    var _a, _b;
    const params = {
        type: 1,
        mode: 3,
        oid: musicItem.aid,
        plat: 1,
        web_location: 1315875,
        wts: Math.floor(Date.now() / 1000)
    };
    const w_rid = await getRid(params);
    const res = (await (axios_1.default.get("https://api.bilibili.com/x/v2/reply/wbi/main", {
        params: Object.assign(Object.assign({}, params), { w_rid })
    }))).data;
    const data = res.data.replies;
    const comments = [];
    for (let i = 0; i < data.length; ++i) {
        comments[i] = formatComment(data[i]);
        if ((_a = data[i].replies) === null || _a === void 0 ? void 0 : _a.length) {
            comments[i].replies = (_b = data[i]) === null || _b === void 0 ? void 0 : _b.replies.map(formatComment);
        }
    }
    return {
        isEnd: true,
        data: comments
    };
}
module.exports = {
    platform: "bilibili",
    appVersion: ">=0.0",
    version: "0.3.0",
    author: "猫头猫",
    cacheControl: "no-cache",
    srcUrl: "https://gitee.com/maotoumao/MusicFreePlugins/raw/v0.1/dist/bilibili/index.js",
    primaryKey: ["id", "aid", "bvid", "cid"],
    hints: {
        importMusicSheet: [
            "bilibili 移动端：APP点击我的，空间，右上角分享，复制链接，浏览器打开切换桌面版网站，点击播放全部视频，复制链接",
            "bilibili H5/PC端：复制收藏夹URL，或者直接输入ID即可",
            "非公开收藏夹无法导入，编辑收藏夹改为公开即可",
            "导入时间和歌单大小有关，请耐心等待",
        ],
    },
    supportedSearchType: ["music", "album", "artist"],
    async search(keyword, page, type) {
        if (type === "album" || type === "music") {
            return await searchAlbum(keyword, page);
        }
        if (type === "artist") {
            return await searchArtist(keyword, page);
        }
    },
    getMediaSource,
    async getAlbumInfo(albumItem) {
        var _a;
        const cidRes = await getCid(albumItem.bvid, albumItem.aid);
        const _ref2 = (_a = cidRes === null || cidRes === void 0 ? void 0 : cidRes.data) !== null && _a !== void 0 ? _a : {};
        const cid = _ref2.cid;
        const pages = _ref2.pages;
        let musicList;
        if (pages.length === 1) {
            musicList = [Object.assign(Object.assign({}, albumItem), { cid: cid })];
        }
        else {
            musicList = pages.map(function (_) {
                return Object.assign(Object.assign({}, albumItem), { cid: _.cid, title: _.part, duration: durationToSec(_.duration), id: _.cid });
            });
        }
        return {
            musicList,
        };
    },
    getArtistWorks,
    getTopLists,
    getTopListDetail,
    importMusicSheet,
    getMusicComments
};

async function getMeasuredSource(musicItem, quality) {
    var _a, _b, _c, _d, _e, _f;
    let cid = musicItem.cid;
    if (!cid) {
        cid = (await getCid(musicItem.bvid, musicItem.aid)).data.cid;
    }
    const _params = musicItem.bvid
        ? {
            bvid: musicItem.bvid,
        }
        : {
            aid: musicItem.aid,
        };
    const res = (await axios_1.default.get("https://api.bilibili.com/x/player/playurl", {
        headers: headers,
        params: Object.assign(Object.assign({}, _params), { cid: cid, fnval: 16 }),
    })).data;
    let url;
    if (res.data.dash) {
        const audios = res.data.dash.audio;
        audios.sort((a, b) => a.bandwidth - b.bandwidth);
        const len = audios.length;
        switch (quality) {
            case "low":
                url = (_a = audios[0]) === null || _a === void 0 ? void 0 : _a.baseUrl;
                break;
            case "standard":
                url = (_b = audios[Math.min(1, len - 1)]) === null || _b === void 0 ? void 0 : _b.baseUrl;
                break;
            case "high":
                url = (_c = audios[Math.min(2, len - 1)]) === null || _c === void 0 ? void 0 : _c.baseUrl;
                break;
            case "super":
                url = (_d = audios[len - 1]) === null || _d === void 0 ? void 0 : _d.baseUrl;
                break;
        }
        if (!url) {
            url = (_e = audios[len - 1]) === null || _e === void 0 ? void 0 : _e.baseUrl;
        }
    }
    else {
        url = res.data.durl[0].url;
    }
    const hostUrl = url.substring(url.indexOf("/") + 2);
    const _headers = {
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/89.0.4389.90 Safari/537.36 Edg/89.0.774.63",
        accept: "*/*",
        host: hostUrl.substring(0, hostUrl.indexOf("/")),
        "accept-encoding": "gzip, deflate, br",
        connection: "keep-alive",
        referer: "https://www.bilibili.com/video/".concat((_f = (musicItem.bvid !== null && musicItem.bvid !== undefined
            ? musicItem.bvid
            : musicItem.aid)) !== null && _f !== void 0 ? _f : ""),
    };
    return syncAddon.withLoudness({ url: url, headers: _headers }, res.data.volume);
}
return { plugin: module.exports, getCid, getRid, getMeasuredSource };
}
const officialBilibili = loadBilibili();
module.exports = syncAddon.enhance(officialBilibili.plugin, loadBilibili(syncAddon.boundedAxios()), lyricCore,
  officialBilibili.getMeasuredSource);
