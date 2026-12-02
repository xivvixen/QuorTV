'use strict';

const bili = require('../bilibili-danmaku');
const tencent = require('./tencent');
const iqiyi = require('./iqiyi');
const youku = require('./youku');
const mgtv = require('./mgtv');
const letv = require('./letv');

const biliProvider = {
  key: 'bilibili',
  display: '哔哩哔哩',
  search: bili.search,
  episodes: bili.episodes,
  comments: bili.comments,
};

const SOURCES = [biliProvider, tencent, iqiyi, youku, mgtv, letv];
const SOURCE_MAP = new Map(SOURCES.map((s) => [s.key, s]));

function getSource(key) {
  return SOURCE_MAP.get(String(key || 'bilibili').toLowerCase()) || null;
}

function listSources() {
  return SOURCES.map((s) => ({ key: s.key, display: s.display }));
}

module.exports = { SOURCES, getSource, listSources };
