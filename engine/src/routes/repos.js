'use strict';
/**
 * /repos/* 路由：空壳仓管理、多仓解析与按需展开子仓、本地包上传导入
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { wrap, readBody } = require('../lib/router');
const { fetchAndParseTvbox, decodeTvboxConfig, parseTvboxConfig } = require('../lib/tvbox-loader');

function repoIdFromUrl(url, prefix) {
  return (prefix || 'repo_') + crypto.createHash('sha1').update(String(url)).digest('hex').slice(0, 10);
}

async function listRepos(req, res, ctx) {
  const includeAll = String((ctx.query && ctx.query.all) || '') === '1';
  const raw = ctx.db.listRepos();
  const all = includeAll ? raw : raw.filter(function (r) { return !!r.enabled; });
  const childrenByParent = new Map();
  all.forEach(function (r) {
    if (r.parent_id) {
      if (!childrenByParent.has(r.parent_id)) childrenByParent.set(r.parent_id, []);
      childrenByParent.get(r.parent_id).push(r);
    }
  });
  return all.filter(function (r) { return !r.parent_id; }).map(function (r) {
    return Object.assign({}, r, { children: childrenByParent.get(r.id) || [] });
  });
}

async function importRepo(req, res, ctx) {
  const body = await readBody(req);
  const j = body.json || {};
  const url = String(j.url || '').trim();
  const customName = String(j.name || '').trim();
  if (!url) throw Object.assign(new Error('缺少仓库地址 url'), { code: 'BAD_REQUEST' });

  const id = String(j.id || repoIdFromUrl(url, 'url_'));
  const parsed = await fetchAndParseTvbox(url, { repoId: id });
  const nowName = customName || (parsed.rawJson && (parsed.rawJson.name || parsed.rawJson.title)) ||
    (function () { try { return new URL(url).hostname; } catch (e) { return id; } })();

  if (parsed.kind === 'multi' || parsed.kind === 'warehouse') {
    const parent = ctx.db.upsertRepo({
      id: id,
      name: nowName,
      kind: parsed.kind,
      source_url: url,
      parent_id: '',
      spider: '',
      meta: { child_count: parsed.children.length }
    });
    const childRepos = [];
    for (let i = 0; i < parsed.children.length; i++) {
      const c = parsed.children[i];
      const cid = repoIdFromUrl(id + '::' + c.url, 'sub_');
      const existing = ctx.db.getRepo(cid);
      const saved = ctx.db.upsertRepo({
        id: cid,
        name: c.name,
        kind: existing ? existing.kind : 'single',
        source_url: c.url,
        parent_id: id,
        spider: existing ? existing.spider : '',
        meta: Object.assign({}, (existing && existing.meta) || {}, { loaded: !!(existing && existing.site_count > 0) }),
        enabled: existing ? existing.enabled : true,
        sort_order: i
      });
      childRepos.push(saved);
    }
    // 可选：立即展开首条子仓以便用户导入多仓后立刻看到源
    if (j.expandFirst && childRepos.length) {
      await _expandChildRepo(ctx, childRepos[0].id);
    }
    return { repo: ctx.db.getRepo(id), children: ctx.db.listRepos({ parentId: id }) };
  }

  if (parsed.kind === 'live') {
    const repo = ctx.db.upsertRepo({
      id: id,
      name: nowName,
      kind: 'live',
      source_url: parsed.finalUrl || url,
      parent_id: String(j.parent_id || ''),
      spider: '',
      meta: { loaded: true, live_count: 1 }
    });
    const liveItems = (parsed.lives || []).map((l, idx) => ({
      name: l.name || nowName || ('直播源 ' + (idx + 1)),
      url: l.url,
      epg: l.epg || '',
      ua: l.ua || ''
    }));
    ctx.db.replaceRepoSites(id, []);
    ctx.db.replaceRepoLives(id, liveItems);
    return { repo: ctx.db.getRepo(id), sites_count: 0, lives_count: liveItems.length };
  }

  // 单仓直接入库
  const repo = ctx.db.upsertRepo({
    id: id,
    name: nowName,
    kind: 'single',
    source_url: url,
    parent_id: String(j.parent_id || ''),
    spider: parsed.spider || '',
    meta: { loaded: true, parse_count: parsed.parses.length }
  });
  const sites = ctx.db.replaceRepoSites(id, parsed.sites);
  ctx.db.replaceRepoLives(id, parsed.lives);
  return { repo: ctx.db.getRepo(id), sites_count: sites.length, lives_count: parsed.lives.length };
}

function _inferPackRoot(rawPath, parentRepo) {
  if (parentRepo && parentRepo.meta && parentRepo.meta.pack_root && fs.existsSync(parentRepo.meta.pack_root)) {
    return parentRepo.meta.pack_root;
  }
  const m = String(rawPath || '').match(/^(.+?\/packs\/[^/]+)/);
  if (m && fs.existsSync(m[1])) return m[1];
  if (parentRepo && parentRepo.meta && parentRepo.meta.dir) {
    const up = path.dirname(parentRepo.meta.dir);
    if (fs.existsSync(up)) return up;
  }
  return '';
}

function _healLocalPath(rawPath, parentRepo) {
  if (!rawPath) return rawPath;
  if (fs.existsSync(rawPath)) return rawPath;
  const packRoot = _inferPackRoot(rawPath, parentRepo);
  const dirsToTry = [];
  if (packRoot) dirsToTry.push(packRoot);
  if (parentRepo && parentRepo.meta && parentRepo.meta.dir) dirsToTry.push(parentRepo.meta.dir);

  // Deduplicate repeated folder segments (e.g. .../tvbox/tvbox/sources/... -> .../tvbox/sources/...)
  const collapsed = String(rawPath).replace(/\/([^/]+)\/\1\//g, '/$1/');
  if (collapsed !== rawPath && fs.existsSync(collapsed)) return collapsed;

  if (packRoot && String(rawPath).startsWith(packRoot)) {
    const rel = String(rawPath).slice(packRoot.length).replace(/^\/+/, '');
    const parts = rel.split('/');
    for (let skip = 1; skip < Math.min(3, parts.length); skip++) {
      const cand = path.join(packRoot, parts.slice(skip).join('/'));
      if (fs.existsSync(cand)) return cand;
    }
  }
  for (const d of dirsToTry) {
    const base = path.basename(rawPath);
    const tailParts = String(rawPath).split('/').slice(-3).join('/');
    const c1 = path.join(d, tailParts);
    if (fs.existsSync(c1)) return c1;
    const c2 = path.join(d, base);
    if (fs.existsSync(c2)) return c2;
  }
  return rawPath;
}

async function _expandChildRepo(ctx, id) {
  const child = ctx.db.getRepo(id);
  if (!child) throw Object.assign(new Error('未找到仓库: ' + id), { code: 'NOT_FOUND' });
  if (!child.source_url) throw Object.assign(new Error('该仓库无仓库地址'), { code: 'BAD_REQUEST' });

  const parent = child.parent_id ? ctx.db.getRepo(child.parent_id) : null;
  let effectiveSourceUrl = child.source_url;
  let parsed;

  if (!/^https?:\/\//i.test(child.source_url)) {
    const rawLocalPath = child.source_url.startsWith('file://')
      ? decodeURIComponent(child.source_url.slice(7))
      : child.source_url;
    const localPath = _healLocalPath(rawLocalPath, parent);
    if (!fs.existsSync(localPath)) {
      throw Object.assign(new Error('本地子仓文件不存在: ' + localPath), { code: 'NOT_FOUND' });
    }
    effectiveSourceUrl = localPath;
    const packRootDir = _inferPackRoot(localPath, parent);
    const json = decodeTvboxConfig(fs.readFileSync(localPath), localPath);
    parsed = parseTvboxConfig(json, {
      localBaseDir: path.dirname(localPath),
      packRootDir: packRootDir,
      repoId: child.id
    });
  } else {
    parsed = await fetchAndParseTvbox(child.source_url, { repoId: child.id });
  }
  if (parsed.kind === 'multi' || parsed.kind === 'warehouse') {
    // 若子仓本身又是二级多仓（如 storeHouse 里套了 urls），也支持展成子仓
    ctx.db.upsertRepo({
      id: child.id,
      name: child.name,
      kind: parsed.kind,
      source_url: effectiveSourceUrl,
      parent_id: child.parent_id,
      meta: { child_count: parsed.children.length, loaded: true }
    });
    const nested = [];
    for (let i = 0; i < parsed.children.length; i++) {
      const c = parsed.children[i];
      const cid = repoIdFromUrl(child.id + '::' + c.url, 'sub_');
      nested.push(ctx.db.upsertRepo({
        id: cid,
        name: c.name,
        kind: 'single',
        source_url: c.url,
        parent_id: child.id,
        meta: { loaded: false },
        sort_order: i
      }));
    }
    return { repo: ctx.db.getRepo(child.id), children: nested, sites_count: 0 };
  }

  if (parsed.kind === 'live') {
    ctx.db.upsertRepo({
      id: child.id,
      name: child.name,
      kind: 'live',
      source_url: parsed.finalUrl || effectiveSourceUrl,
      parent_id: child.parent_id,
      spider: '',
      meta: { loaded: true, live_count: (parsed.lives || []).length },
      enabled: child.enabled,
      sort_order: child.sort_order
    });
    ctx.db.replaceRepoSites(child.id, []);
    ctx.db.replaceRepoLives(child.id, parsed.lives || []);
    return { repo: ctx.db.getRepo(child.id), sites_count: 0, lives_count: (parsed.lives || []).length };
  }

  ctx.db.upsertRepo({
    id: child.id,
    name: child.name,
    kind: 'single',
    source_url: effectiveSourceUrl,
    parent_id: child.parent_id,
    spider: parsed.spider || '',
    meta: { loaded: true, parse_count: parsed.parses.length, resolved_url: parsed.finalUrl || '' },
    enabled: child.enabled,
    sort_order: child.sort_order
  });
  const sites = ctx.db.replaceRepoSites(child.id, parsed.sites);
  ctx.db.replaceRepoLives(child.id, parsed.lives);
  return { repo: ctx.db.getRepo(child.id), sites_count: sites.length, lives_count: parsed.lives.length };
}

function _resolveLocalMainConfigFile(repo) {
  if (repo.meta && repo.meta.config_file && fs.existsSync(repo.meta.config_file)) {
    return repo.meta.config_file;
  }
  const dir = (repo.meta && repo.meta.dir) || '';
  const packRoot = _inferPackRoot(dir, repo);
  const m = String(repo.source_url || '').match(/\(([^)]+)\)\s*$/);
  if (m && packRoot) {
    const c1 = path.join(packRoot, m[1]);
    if (fs.existsSync(c1)) return c1;
  }
  if (dir) {
    for (const f of ['line.json', 'config.json', 'tvbox.json', 'index.json', 'main.json', 'sites.json']) {
      const c2 = path.join(dir, f);
      if (fs.existsSync(c2)) return c2;
    }
  }
  return '';
}

async function expandOrRefreshRepo(req, res, ctx) {
  const id = ctx.params.id;
  const repo = ctx.db.getRepo(id);
  if (!repo) throw Object.assign(new Error('未找到仓库: ' + id), { code: 'NOT_FOUND' });
  if (!repo.parent_id && repo.kind === 'local') {
    const cfgFile = _resolveLocalMainConfigFile(repo);
    if (!cfgFile) throw Object.assign(new Error('无法定位本地包主配置文件'), { code: 'NOT_FOUND' });
    const packRoot = _inferPackRoot(cfgFile, repo);
    const json = decodeTvboxConfig(fs.readFileSync(cfgFile), cfgFile);
    const parsed = parseTvboxConfig(json, {
      localBaseDir: path.dirname(cfgFile),
      packRootDir: packRoot,
      repoId: repo.id
    });
    const newMeta = Object.assign({}, repo.meta || {}, {
      loaded: true,
      pack_root: packRoot || path.dirname(cfgFile),
      config_file: cfgFile,
      sub_kind: parsed.kind
    });
    ctx.db.upsertRepo(Object.assign({}, repo, { spider: parsed.spider || '', meta: newMeta }));
    if (parsed.kind === 'multi' || parsed.kind === 'warehouse') {
      const oldChildren = ctx.db.listRepos({ parentId: repo.id });
      const oldByName = new Map(oldChildren.map((c) => [c.name, c]));
      const outChildren = [];
      for (let idx = 0; idx < parsed.children.length; idx++) {
        const c = parsed.children[idx];
        const prev = oldByName.get(c.name);
        const cid = prev ? prev.id : repoIdFromUrl(repo.id + '::' + c.url, 'lsub_');
        outChildren.push(ctx.db.upsertRepo({
          id: cid,
          name: c.name,
          kind: prev ? prev.kind : 'single',
          source_url: c.url,
          parent_id: repo.id,
          spider: prev ? prev.spider : '',
          meta: Object.assign({}, (prev && prev.meta) || {}, { loaded: !!(prev && prev.site_count > 0) }),
          enabled: prev ? prev.enabled : true,
          sort_order: idx
        }));
      }
      return { repo: ctx.db.getRepo(id), children: outChildren };
    }
    const sites = ctx.db.replaceRepoSites(repo.id, parsed.sites);
    ctx.db.replaceRepoLives(repo.id, parsed.lives);
    return { repo: ctx.db.getRepo(id), sites_count: sites.length, lives_count: parsed.lives.length };
  }
  if (!repo.parent_id && (repo.kind === 'multi' || repo.kind === 'warehouse')) {
    const parsed = await fetchAndParseTvbox(repo.source_url, { repoId: repo.id });
    ctx.db.upsertRepo(Object.assign({}, repo, { meta: { child_count: (parsed.children || []).length } }));
    (parsed.children || []).forEach(function (c, idx) {
      const cid = repoIdFromUrl(repo.id + '::' + c.url, 'sub_');
      const ex = ctx.db.getRepo(cid);
      ctx.db.upsertRepo({
        id: cid,
        name: c.name,
        kind: ex ? ex.kind : 'single',
        source_url: c.url,
        parent_id: repo.id,
        spider: ex ? ex.spider : '',
        meta: Object.assign({}, (ex && ex.meta) || {}, { loaded: !!(ex && ex.site_count > 0) }),
        enabled: ex ? ex.enabled : true,
        sort_order: idx
      });
    });
    return { repo: ctx.db.getRepo(id), children: ctx.db.listRepos({ parentId: id }) };
  }
  return _expandChildRepo(ctx, id);
}

async function uploadRepo(req, res, ctx) {
  const limit = 150 * 1024 * 1024; // 150MB 兼容本地整合包
  const body = await readBody(req, limit);
  let imp;
  if (body.json && body.json.localPath) {
    imp = await ctx.packImporter.importLocalPath(body.json.localPath, { name: body.json.name });
  } else if (body.json && body.json.base64) {
    const buf = Buffer.from(String(body.json.base64), 'base64');
    imp = await ctx.packImporter.importBuffer(body.json.filename || 'pack.zip', buf, { name: body.json.name });
  } else {
    const filename = req.headers['x-filename'] ? decodeURIComponent(String(req.headers['x-filename'])) : 'upload.zip';
    const name = req.headers['x-repo-name'] ? decodeURIComponent(String(req.headers['x-repo-name'])) : '';
    if (!body.raw || !body.raw.length) {
      throw Object.assign(new Error('上传内容为空'), { code: 'BAD_REQUEST' });
    }
    imp = await ctx.packImporter.importBuffer(filename, body.raw, { name: name });
  }

  const parsed = imp.parsed;
  ctx.db.upsertRepo({
    id: imp.packId,
    name: imp.name,
    kind: 'local',
    source_url: imp.source_url,
    parent_id: '',
    spider: parsed.spider || '',
    meta: {
      loaded: true,
      dir: imp.dir,
      pack_root: imp.packRoot || imp.dir,
      config_file: imp.configFile || '',
      sub_kind: parsed.kind,
      configs: imp.allConfigs || []
    }
  });

  if (parsed.kind === 'multi' || parsed.kind === 'warehouse') {
    const children = [];
    for (let i = 0; i < parsed.children.length; i++) {
      const c = parsed.children[i];
      const cid = repoIdFromUrl(imp.packId + '::' + c.url, 'lsub_');
      children.push(ctx.db.upsertRepo({
        id: cid,
        name: c.name,
        kind: 'single',
        source_url: c.url,
        parent_id: imp.packId,
        meta: { loaded: false },
        sort_order: i
      }));
    }
    return { repo: ctx.db.getRepo(imp.packId), children: children, sites_count: 0 };
  }

  const sites = ctx.db.replaceRepoSites(imp.packId, parsed.sites);
  ctx.db.replaceRepoLives(imp.packId, parsed.lives);
  return { repo: ctx.db.getRepo(imp.packId), sites_count: sites.length, lives_count: parsed.lives.length };
}

async function patchRepo(req, res, ctx) {
  const id = ctx.params.id;
  const body = await readBody(req);
  const j = body.json || {};
  const cur = ctx.db.getRepo(id);
  if (!cur) throw Object.assign(new Error('未找到仓库: ' + id), { code: 'NOT_FOUND' });
  if (j.enabled !== undefined) ctx.db.setRepoEnabled(id, !!j.enabled);
  if (j.name !== undefined) ctx.db.upsertRepo(Object.assign({}, cur, { name: String(j.name) }));
  return ctx.db.getRepo(id);
}

async function deleteRepo(req, res, ctx) {
  const id = ctx.params.id;
  const resDel = ctx.db.deleteRepo(id);
  if (!resDel.deleted) throw Object.assign(new Error('未找到仓库: ' + id), { code: 'NOT_FOUND' });
  return resDel;
}

module.exports = {
  mount: function (router) {
    router.get('/repos', wrap(listRepos));
    router.post('/repos/import', wrap(importRepo));
    router.post('/repos/upload', wrap(uploadRepo));
    router.post('/repos/:id/expand', wrap(expandOrRefreshRepo));
    router.post('/repos/:id/refresh', wrap(expandOrRefreshRepo));
    router.patch('/repos/:id', wrap(patchRepo));
    router.delete('/repos/:id', wrap(deleteRepo));
    return router;
  }
};
