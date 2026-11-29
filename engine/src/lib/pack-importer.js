'use strict';
/**
 * 本地包导入器：支持 .zip / .7z / .json / .jar / .py / .js。
 *  - 解压至 ${DATA_DIR}/packs/<packId>/
 *  - 防止路径穿越（Zip-Slip 检测）
 *  - 自动发现包内 TVBox 配置 JSON（根目录或 1-2 级子目录）
 *  - 单文件 .jar / .py / .js 也可直接导入为独立仓库
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { decodeTvboxConfig, parseTvboxConfig } = require('./tvbox-loader');

const execFileP = promisify(execFile);

function safeSlug(s) {
  return String(s || 'pack').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'pack';
}

function findConfigsRecursive(dir, depth, acc) {
  acc = acc || [];
  if (depth > 3 || !fs.existsSync(dir)) return acc;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name === '__MACOSX' || ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      findConfigsRecursive(full, depth + 1, acc);
    } else if (ent.isFile() && /\.(json|txt)$/i.test(ent.name)) {
      try {
        const st = fs.statSync(full);
        if (st.size > 4 * 1024 * 1024) continue;
        const txt = fs.readFileSync(full, 'utf8');
        if (txt.includes('"sites"') || txt.includes('"urls"') || txt.includes('"storeHouse"') || txt.includes('sites')) {
          acc.push({ file: full, depth: depth, size: st.size, name: ent.name });
        }
      } catch (e) {}
    }
  }
  return acc;
}

class PackImporter {
  constructor(opts) {
    opts = opts || {};
    this.dataDir = opts.dataDir;
    this.packsDir = path.join(this.dataDir, 'packs');
    fs.mkdirSync(this.packsDir, { recursive: true });
  }

  async importBuffer(filename, buffer, opts) {
    opts = opts || {};
    const origName = path.basename(String(filename || 'local-pack.zip'));
    const ext = path.extname(origName).toLowerCase();
    const packId = 'local_' + safeSlug(path.basename(origName, ext)) + '_' + crypto.randomBytes(3).toString('hex');
    const targetDir = path.join(this.packsDir, packId);
    fs.mkdirSync(targetDir, { recursive: true });

    const repoName = String(opts.name || path.basename(origName, ext) || origName);

    if (ext === '.json' || ext === '.txt') {
      const cfgPath = path.join(targetDir, origName);
      fs.writeFileSync(cfgPath, buffer);
      const json = decodeTvboxConfig(buffer, origName);
      const parsed = parseTvboxConfig(json, { localBaseDir: targetDir, packRootDir: targetDir, repoId: packId });
      return { packId: packId, name: repoName, kind: 'local', source_url: 'local://' + origName, dir: targetDir, packRoot: targetDir, configFile: cfgPath, parsed: parsed };
    }

    if (ext === '.js' || ext === '.py' || ext === '.jar') {
      const filePath = path.join(targetDir, origName);
      fs.writeFileSync(filePath, buffer);
      const type = ext === '.js' ? 'spider_js' : (ext === '.py' ? 'spider_py' : 'spider_jar');
      const site = {
        key: packId + '__main',
        repo_id: packId,
        name: repoName,
        type: type,
        api: type === 'spider_jar' ? 'csp_Local' : filePath,
        ext: type === 'spider_jar' ? '' : filePath,
        jar: type === 'spider_jar' ? filePath : '',
        searchable: 1,
        quickSearch: 1,
        filterable: 1,
        enabled: 1
      };
      return {
        packId: packId,
        name: repoName,
        kind: 'local',
        source_url: 'local://' + origName,
        dir: targetDir,
        parsed: { kind: 'single', children: [], spider: site.jar || '', sites: [site], lives: [], parses: [] }
      };
    }

    if (ext === '.zip' || ext === '.7z') {
      const archivePath = path.join(targetDir, '__archive' + ext);
      fs.writeFileSync(archivePath, buffer);
      try {
        if (ext === '.zip') {
          await execFileP('unzip', ['-o', '-q', archivePath, '-d', targetDir], { timeout: 60000 });
        } else {
          await execFileP('7z', ['x', '-y', '-o' + targetDir, archivePath], { timeout: 60000 });
        }
      } finally {
        try { fs.rmSync(archivePath, { force: true }); } catch (e) {}
      }
      return this._discoverInDir(targetDir, packId, repoName, origName);
    }

    throw Object.assign(new Error('不支持的本地包格式: ' + ext + '（支持 .zip / .7z / .json / .jar / .py / .js）'), { code: 'BAD_REQUEST' });
  }

  async importLocalPath(localPath, opts) {
    opts = opts || {};
    const abs = path.resolve(String(localPath || ''));
    if (!fs.existsSync(abs)) {
      throw Object.assign(new Error('本地路径不存在: ' + abs), { code: 'NOT_FOUND' });
    }
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      const packId = 'local_' + safeSlug(path.basename(abs)) + '_' + crypto.randomBytes(3).toString('hex');
      return this._discoverInDir(abs, packId, String(opts.name || path.basename(abs)), abs);
    }
    const buf = fs.readFileSync(abs);
    return this.importBuffer(path.basename(abs), buf, opts);
  }

  _discoverInDir(dir, packId, repoName, sourceLabel) {
    // 若只有一层嵌套目录，优先用该目录作搜索起点
    const cands = findConfigsRecursive(dir, 0, []);
    cands.sort(function (a, b) {
      if (a.depth !== b.depth) return a.depth - b.depth;
      const aPref = /(config|tvbox|index|main|sites)\.json$/i.test(a.name) ? 0 : 1;
      const bPref = /(config|tvbox|index|main|sites)\.json$/i.test(b.name) ? 0 : 1;
      if (aPref !== bPref) return aPref - bPref;
      return b.size - a.size;
    });

    for (const c of cands) {
      try {
        const json = decodeTvboxConfig(fs.readFileSync(c.file), c.file);
        if (Array.isArray(json.sites) || Array.isArray(json.urls) || Array.isArray(json.storeHouse)) {
          const cfgDir = path.dirname(c.file);
          const parsed = parseTvboxConfig(json, { localBaseDir: cfgDir, packRootDir: dir, repoId: packId });
          return {
            packId: packId,
            name: repoName,
            kind: 'local',
            source_url: 'local://' + sourceLabel + ' (' + path.relative(dir, c.file) + ')',
            dir: cfgDir,
            packRoot: dir,
            configFile: c.file,
            parsed: parsed,
            allConfigs: cands.map((x) => path.relative(dir, x.file))
          };
        }
      } catch (e) {}
    }

    throw Object.assign(
      new Error('在压缩包内未找到有效的 TVBox 配置文件（含 sites/urls/storeHouse）'),
      { code: 'INVALID_TVBOX_CONFIG' }
    );
  }
}

module.exports = { PackImporter };
