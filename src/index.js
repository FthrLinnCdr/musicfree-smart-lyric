'use strict';

const { search, getLyric } = require('./lyric-core');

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
