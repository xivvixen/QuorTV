'use strict';
/**
 * /pan/* 路由：网盘扫码登录、状态轮询、手工录入 Cookie、退出清理
 */

const { wrap, readBody } = require('../lib/router');
const PA = require('../lib/panauth');

async function providers() {
  return PA.listProviders().map(function (p) {
    const rec = PA.getCookie(p.id);
    return Object.assign({}, p, {
      logged_in: !!rec,
      updated_at: rec ? (rec.updated_at || 0) : 0
    });
  });
}

async function qrStart(req) {
  const body = await readBody(req);
  const j = body.json || {};
  return PA.start(String(j.provider || ''), j.site_key);
}

async function qrPoll(req, res, ctx) {
  return PA.status(ctx.query.id);
}

async function saveCookie(req) {
  const body = await readBody(req);
  const j = body.json || {};
  return PA.manual(String(j.provider || ''), j.cookie, j.id);
}

async function removeCookie(req, res, ctx) {
  return PA.logout(String(ctx.params.provider || ''));
}

module.exports = {
  mount: function (router) {
    router.get('/pan/providers', wrap(providers));
    router.post('/pan/qr', wrap(qrStart));
    router.get('/pan/poll', wrap(qrPoll));
    router.post('/pan/cookie', wrap(saveCookie));
    router.delete('/pan/:provider', wrap(removeCookie));
    return router;
  }
};
