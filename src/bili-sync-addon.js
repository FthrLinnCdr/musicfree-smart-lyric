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
