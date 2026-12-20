#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""engines/py/host.py —— Py 爬虫宿主（契约 §5.2 JSON-RPC 行协议）

stdin 每行一个 JSON 请求 -> stdout 每行一个 JSON 响应；日志一律走 stderr。
请求: {"id":1,"action":"home","site":{...},"args":{...}}
响应: {"id":1,"ok":true,"data":{}} / {"id":1,"ok":false,"error":{"code":"ENGINE_ERROR","message":"..."}}

支持的脚本形态（自动探测）:
  A) TVBox 类式: class Spider: def init(self, extend=""); def homeContent(self, filter); categoryContent(tid, pg, filter, extend);
     detailContent(ids); searchContent(key, quick); playerContent(flag, id, vipFlags)
  B) 类式别名: class BaseSpider / class SpiderXxx（取第一个可实例化且有 homeContent/home 的类）
  C) 函数式: 模块级 home() / category(tid, page) / detail(id) / search(wd) / play(flag, id)
Python 3.9 兼容（不使用 match / 3.10+ 语法）。
"""
import sys
import os
import io
import re
import json
import time
import gzip
import ssl
import zlib
import base64
import hashlib
import inspect
import importlib.util
import traceback
import urllib.request
import urllib.parse
import urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS_DIR = os.path.join(HERE, 'scripts')
UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36')

sys.path.insert(0, HERE)


def log(*args):
    try:
        sys.stderr.write('[py-host] ' + ' '.join([str(a) for a in args]) + '\n')
        sys.stderr.flush()
    except Exception:
        pass


# ---------------------------------------------------------------- HTTP 帮助
class Resp(object):
    """最小 requests.Response 兼容对象"""

    def __init__(self, status_code, headers, content, url=''):
        self.status_code = int(status_code)
        self.headers = headers or {}
        self.content = content or b''
        self.url = url
        self.encoding = None
        self.ok = 200 <= self.status_code < 400

    @property
    def text(self):
        return decode_body(self.content, self.headers, self.encoding)

    def json(self):
        return json.loads(self.text)


def decode_body(raw, headers=None, encoding=None):
    if raw is None:
        return ''
    if isinstance(raw, str):
        return raw
    charset = encoding
    if not charset and headers:
        ctype = ''
        for k, v in (headers.items() if hasattr(headers, 'items') else []):
            if str(k).lower() == 'content-type':
                ctype = str(v)
        m = re.search(r'charset=([\w\-]+)', ctype, re.I)
        if m:
            charset = m.group(1)
    if not charset:
        head = raw[:2048]
        m = re.search(rb'charset=["\x27]?([\w\-]+)', head, re.I)
        if m:
            charset = m.group(1).decode('ascii', 'ignore')
    for enc in [charset, 'utf-8', 'gb18030', 'big5', 'latin-1']:
        if not enc:
            continue
        enc = enc.lower()
        if enc in ('gb2312', 'gbk'):
            enc = 'gb18030'
        try:
            return raw.decode(enc)
        except (LookupError, UnicodeDecodeError):
            continue
    return raw.decode('utf-8', 'replace')


_SSL_CTX = ssl.create_default_context()
_SSL_CTX.check_hostname = False
_SSL_CTX.verify_mode = ssl.CERT_NONE


def http_fetch(url, headers=None, method='GET', data=None, timeout=15, retry=1, allow_redirect=True):
    """urllib 版抓取（带 UA / 重试 / gzip / 不校验证书），返回 Resp"""
    headers = dict(headers or {})
    low = dict((str(k).lower(), str(v)) for k, v in headers.items())
    if 'user-agent' not in low:
        headers['User-Agent'] = UA
    if 'accept-encoding' not in low:
        headers['Accept-Encoding'] = 'gzip, deflate'
    body = None
    if data is not None:
        if isinstance(data, dict):
            body = urllib.parse.urlencode(data).encode('utf-8')
            if 'content-type' not in low:
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
        elif isinstance(data, str):
            body = data.encode('utf-8')
        else:
            body = data
    last_err = None
    tries = max(1, int(retry) + 1)
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=body, headers=headers, method=str(method).upper())
            with urllib.request.urlopen(req, timeout=timeout, context=_SSL_CTX) as f:
                raw = f.read()
                hdrs = dict(f.headers.items())
                enc = (hdrs.get('Content-Encoding') or '').lower()
                if 'gzip' in enc:
                    try:
                        raw = gzip.decompress(raw)
                    except Exception:
                        pass
                elif 'deflate' in enc:
                    try:
                        raw = zlib.decompress(raw)
                    except Exception:
                        try:
                            raw = zlib.decompress(raw, -zlib.MAX_WBITS)
                        except Exception:
                            pass
                return Resp(f.status, hdrs, raw, url)
        except urllib.error.HTTPError as e:
            raw = b''
            try:
                raw = e.read()
            except Exception:
                pass
            return Resp(e.code, dict(e.headers.items()) if e.headers else {}, raw, url)
        except Exception as e:  # URLError / timeout / ssl
            last_err = e
            if i + 1 < tries:
                time.sleep(0.4 * (i + 1))
    raise IOError('http fetch failed: %s (%s)' % (url, last_err))


# ------------------------------------------------- requests 兼容层（无真 requests 时）
class _ReqSession(object):
    def __init__(self):
        self.headers = {}
        self.cookies = {}

    def _merge(self, headers):
        h = dict(self.headers)
        h.update(headers or {})
        return h

    def get(self, url, **kw):
        return self.request('GET', url, **kw)

    def post(self, url, **kw):
        return self.request('POST', url, **kw)

    def request(self, method, url, **kw):
        headers = self._merge(kw.get('headers'))
        data = kw.get('data')
        if data is None:
            data = kw.get('json')
            if data is not None:
                import json as _j
                data = _j.dumps(data)
                headers.setdefault('Content-Type', 'application/json')
        elif isinstance(data, str):
            pass
        return http_fetch(url, headers=headers, method=method, data=data,
                          timeout=kw.get('timeout') or 15, retry=0)

    def close(self):
        pass


def _install_requests_shim():
    """若环境没有真 requests，则注入最小 shim（get/post/Session）"""
    try:
        import requests  # noqa: F401
        return 'real'
    except Exception:
        pass
    import types
    mod = types.ModuleType('requests')
    default_session = _ReqSession()

    def get(url, **kw):
        return default_session.get(url, **kw)

    def post(url, **kw):
        return default_session.post(url, **kw)

    def request(method, url, **kw):
        return default_session.request(method, url, **kw)

    class Session(_ReqSession):
        pass

    class Response(Resp):
        pass

    mod.get = get
    mod.post = post
    mod.request = request
    mod.Session = Session
    mod.Response = Response
    mod.get.__doc__ = 'urllib shim'
    sys.modules['requests'] = mod
    return 'shim'


REQUESTS_MODE = _install_requests_shim()


def _install_base_spider_shim():
    """若环境没有 base.spider，注入兼容 TVBox Python Spider 基类。"""
    if 'base.spider' in sys.modules:
        return
    try:
        import base.spider  # noqa: F401
        return
    except Exception:
        pass
    import types
    base_pkg = sys.modules.get('base') or types.ModuleType('base')
    spider_mod = types.ModuleType('base.spider')

    class Spider(object):
        def init(self, extend=''):
            pass

        def getName(self):
            return self.__class__.__name__

        def isVideoFormat(self, url):
            return False

        def manualVideoCheck(self):
            return False

        def destroy(self):
            pass

        def homeContent(self, filter):
            return {'class': [], 'list': []}

        def homeVideoContent(self):
            return {'list': []}

        def categoryContent(self, tid, pg, filter, extend):
            return {'list': []}

        def detailContent(self, ids):
            return {'list': []}

        def searchContent(self, key, quick, pg='1'):
            return {'list': []}

        def playerContent(self, flag, id, vipFlags):
            return {'parse': 0, 'url': id}

        def localProxy(self, param):
            return None

        def fetch(self, url, params=None, headers=None, cookies=None, timeout=15, **kw):
            u = str(url)
            if params and isinstance(params, dict):
                sep = '&' if '?' in u else '?'
                u = u + sep + urllib.parse.urlencode(params)
            hdrs = dict(headers or {})
            if cookies and isinstance(cookies, dict):
                hdrs.setdefault('Cookie', '; '.join('%s=%s' % (k, v) for k, v in cookies.items()))
            return http_fetch(u, headers=hdrs, method='GET', timeout=timeout or 15)

        def post(self, url, data=None, json=None, headers=None, cookies=None, timeout=15, **kw):
            hdrs = dict(headers or {})
            if cookies and isinstance(cookies, dict):
                hdrs.setdefault('Cookie', '; '.join('%s=%s' % (k, v) for k, v in cookies.items()))
            payload = data
            if payload is None and json is not None:
                import json as _j
                payload = _j.dumps(json)
                hdrs.setdefault('Content-Type', 'application/json')
            return http_fetch(str(url), headers=hdrs, method='POST', data=payload, timeout=timeout or 15)

        def html(self, content):
            try:
                from lxml import etree
                return etree.HTML(content)
            except Exception:
                return None

        def regStr(self, reg, src, group=1):
            m = re.search(reg, str(src or ''), re.S)
            return m.group(group) if m else ''

        def cleanText(self, src):
            return re.sub(r'[\s]+', ' ', str(src or '')).strip()

        def getProxyUrl(self):
            return ''

        _cache_store = {}

        def getCache(self, key):
            return self._cache_store.get(str(key))

        def setCache(self, key, value):
            self._cache_store[str(key)] = value
            return value

        def delCache(self, key):
            self._cache_store.pop(str(key), None)

        def getDependence(self):
            return []

        def log(self, msg):
            log(msg)

    spider_mod.Spider = Spider
    base_pkg.spider = spider_mod
    sys.modules['base'] = base_pkg
    sys.modules['base.spider'] = spider_mod


_install_base_spider_shim()


# ---------------------------------------------------------------- 脚本加载
def _safe_key(key):
    return re.sub(r'[^A-Za-z0-9._~-]', '_', str(key or 'x'))[:80] or 'x'


def _sha1(s):
    return hashlib.sha1(str(s).encode('utf-8')).hexdigest()[:12]


def resolve_script(site, ctx=None):
    """优先使用指向 .py 脚本的 api（TVBox Python 源常见 api=xxx.py, ext='{"site":...}'），
    再回退到 ext。支持 http(s) URL / file:// / 本地路径。返回本地 py 文件路径。"""
    if not os.path.isdir(SCRIPTS_DIR):
        os.makedirs(SCRIPTS_DIR)
    key = _safe_key(site.get('key'))
    api = str(site.get('api') or '').strip()
    ext = str(site.get('ext') or '').strip()

    def _looks_like_script(s):
        if not s:
            return False
        if s.startswith('{') or s.startswith('['):
            return False
        return (
            s.endswith('.py')
            or '.py?' in s
            or s.startswith('file://')
            or os.path.isfile(s)
            or bool(re.match(r'^https?://', s))
        )

    src = ''
    if api and (api.endswith('.py') or '.py?' in api or os.path.isfile(api) or api.startswith('file://')):
        src = api
    elif _looks_like_script(ext):
        src = ext
    elif _looks_like_script(api):
        src = api

    if not src:
        raise ValueError('未找到有效的 .py 脚本路径 (api=%s, ext=%s)' % (api[:80], ext[:80]))
    if os.path.isfile(src):
        return os.path.abspath(src)
    if src.startswith('file://'):
        p = urllib.parse.unquote(src[7:])
        if os.path.isfile(p):
            return os.path.abspath(p)
        raise ValueError('file:// 路径不存在: ' + p)
    if not re.match(r'^https?://', src):
        cand = os.path.join(HERE, src)
        if os.path.isfile(cand):
            return os.path.abspath(cand)
        raise ValueError('脚本既不是 URL 也不是本地文件: ' + src)
    ext = src

    dest = os.path.join(SCRIPTS_DIR, key + '.py')
    meta = os.path.join(SCRIPTS_DIR, key + '.meta')
    want = _sha1(ext)
    if os.path.isfile(dest) and os.path.isfile(meta):
        try:
            with open(meta, 'r') as f:
                if f.read().strip() == want:
                    return dest
        except Exception:
            pass
    headers = site.get('headers') or {}
    if site.get('referer'):
        headers = dict(headers)
        headers.setdefault('Referer', site['referer'])
    if site.get('ua'):
        headers = dict(headers)
        headers['User-Agent'] = site['ua']
    r = http_fetch(ext, headers=headers, timeout=30, retry=2)
    if r.status_code >= 400:
        raise IOError('下载 py 脚本失败 HTTP %s: %s' % (r.status_code, ext))
    text = r.text
    with open(dest, 'w', encoding='utf-8') as f:
        f.write(text)
    with open(meta, 'w', encoding='utf-8') as f:
        f.write(want)
    log('下载脚本', ext, '->', dest, len(text), 'chars')
    return dest


_LOADED = {}


def load_module(path):
    parent_dir = os.path.dirname(os.path.abspath(path))
    if parent_dir and parent_dir not in sys.path:
        sys.path.insert(0, parent_dir)
    st = os.stat(path)
    sig = '%s:%s:%s' % (path, st.st_mtime, st.st_size)
    if sig in _LOADED:
        return _LOADED[sig]
    name = 'wpy_' + _safe_key(os.path.basename(path).rsplit('.', 1)[0]) + '_' + _sha1(sig)
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError('无法加载模块: ' + path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    _LOADED[sig] = mod
    return mod


def _arity(fn):
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return 0
    n = 0
    for p in sig.parameters.values():
        if p.kind in (p.VAR_POSITIONAL, p.VAR_KEYWORD):
            continue
        if p.default is not p.empty:
            continue
        n += 1
    return n


def call_flex(fn, *args):
    """按函数实际所需必填参数个数截断调用，兼容不同签名"""
    n = _arity(fn)
    if n <= 0:
        return fn()
    return fn(*args[:n])


def _find_entry(mod):
    """优先级: Spider 类 > 任意带 homeContent/home 的类 > 模块级函数"""
    names = list(vars(mod).keys())
    if 'Spider' in names and inspect.isclass(getattr(mod, 'Spider')):
        return getattr(mod, 'Spider'), 'class'
    for nm in names:
        obj = getattr(mod, nm)
        if inspect.isclass(obj) and (hasattr(obj, 'homeContent') or hasattr(obj, 'home')):
            return obj, 'class'
    for fn in ('home', 'homeContent'):
        if callable(getattr(mod, fn, None)):
            return mod, 'module'
    raise ImportError('脚本里没有可用的入口（找不到 Spider 类或模块级 home 函数）: ' + str(getattr(mod, '__file__', '?')))


def get_spider(site):
    """返回 (obj, kind)，obj 已 init。缓存按 (key, ext) 复用。"""
    key = _safe_key(site.get('key'))
    ext = str(site.get('ext') or '')
    ck = key + '|' + ext
    if ck in SPIDERS:
        return SPIDERS[ck]
    path = resolve_script(site)
    mod = load_module(path)
    entry, kind = _find_entry(mod)
    if kind == 'class':
        obj = entry()
        init = getattr(obj, 'init', None)
        if callable(init):
            call_flex(init, str(site.get('ext') or ''), site)
    else:
        obj = mod
        init = getattr(obj, 'init', None)
        if callable(init):
            try:
                call_flex(init, str(site.get('ext') or ''))
            except Exception as e:
                log('模块级 init 失败(忽略)', e)
    SPIDERS[ck] = (obj, kind, mod)
    return SPIDERS[ck]


SPIDERS = {}


# ---------------------------------------------------------------- 规整
def as_obj(x):
    """字符串可能是 JSON，统一转对象"""
    if isinstance(x, (bytes, bytearray)):
        x = x.decode('utf-8', 'replace')
    if isinstance(x, str):
        s = x.strip()
        if s[:1] in ('{', '['):
            try:
                return json.loads(s)
            except Exception:
                return x
    return x


def pick(d, *names):
    for n in names:
        if isinstance(d, dict) and d.get(n) not in (None, ''):
            return d.get(n)
    return ''


def norm_vod(site, raw):
    r = as_obj(raw) or {}
    if not isinstance(r, dict):
        return None
    return {
        'site': site.get('key', ''),
        'site_name': site.get('name') or site.get('key', ''),
        'vod_id': str(pick(r, 'vod_id', 'id', 'ids', 'vodId')),
        'vod_name': str(pick(r, 'vod_name', 'name', 'title')),
        'vod_pic': str(pick(r, 'vod_pic', 'pic', 'img')),
        'vod_remarks': str(pick(r, 'vod_remarks', 'remarks', 'note')),
        'vod_year': str(pick(r, 'vod_year', 'year')),
        'vod_area': str(pick(r, 'vod_area', 'area')),
        'vod_lang': str(pick(r, 'vod_lang', 'lang')),
        'type_id': str(pick(r, 'type_id', 'tid')),
        'type_name': str(pick(r, 'type_name', 'tname')),
        'vod_actor': str(pick(r, 'vod_actor', 'actor')),
        'vod_director': str(pick(r, 'vod_director', 'director')),
        'vod_content': str(pick(r, 'vod_content', 'content', 'des', 'desc')),
        'vod_score': str(pick(r, 'vod_score', 'score')),
        'vod_play_from': str(pick(r, 'vod_play_from', 'play_from')),
        'vod_play_url': str(pick(r, 'vod_play_url', 'play_url')),
    }


def norm_class(raw):
    r = as_obj(raw) or {}
    if isinstance(r, str):
        return {'type_id': r, 'type_name': r, 'type_pid': '0'}
    if not isinstance(r, dict):
        return None
    return {
        'type_id': str(pick(r, 'type_id', 'id', 'tid')),
        'type_name': str(pick(r, 'type_name', 'name', 'title')),
        'type_pid': str(pick(r, 'type_pid', 'pid') or '0'),
    }


def split_play(play_from, play_url):
    froms = [s.strip() for s in re.split(r'\$\$\$|\$\$|\|\|\|', str(play_from or '')) if s.strip()]
    groups = re.split(r'\$\$\$|\$\$|\|\|\|', str(play_url or ''))
    flags = {}
    order = []
    for gi, grp in enumerate(groups):
        flag = froms[gi] if gi < len(froms) else (froms[0] if froms else 'src%d' % (gi + 1))
        eps = []
        for line in str(grp or '').split('#'):
            line = line.strip()
            if not line:
                continue
            if '$' in line:
                nm, url = line.split('$', 1)
            else:
                nm, url = '第%d集' % (len(eps) + 1), line
            if not url.strip():
                continue
            eps.append({'name': nm.strip(), 'url': url.strip()})
        if not eps:
            continue
        if flag not in flags:
            flags[flag] = []
            order.append(flag)
        flags[flag].extend(eps)
    return flags, order


MEDIA_RE = re.compile(r'\.(m3u8|mp4|flv)(\?|#|$)', re.I)


def pick_episodes(flags, order):
    for f in order:
        if any(MEDIA_RE.search(e['url']) for e in flags[f]):
            return f, flags[f]
    if order:
        return order[0], flags[order[0]]
    return '', []


# ---------------------------------------------------------------- action 实现
def act_init(site, args):
    obj, kind, mod = get_spider(site)
    info = {'loaded': True, 'kind': kind, 'entry': getattr(obj, '__class__', type(obj)).__name__,
            'file': getattr(mod, '__file__', ''), 'requests': REQUESTS_MODE}
    return info


def act_home(site, args):
    obj, kind, mod = get_spider(site)
    data = None
    if hasattr(obj, 'homeContent'):
        data = call_flex(obj.homeContent, bool(args.get('filter') or False))
    elif hasattr(obj, 'home'):
        data = call_flex(obj.home)
    data = as_obj(data) or {}
    if not isinstance(data, dict):
        data = {'list': data if isinstance(data, list) else []}
    out = {
        'class': [c for c in [norm_class(x) for x in (data.get('class') or [])] if c],
        'list': [v for v in [norm_vod(site, x) for x in (data.get('list') or [])] if v],
    }
    if data.get('filters'):
        out['filters'] = data['filters']
    return out


def act_category(site, args):
    obj, kind, mod = get_spider(site)
    tid = str(args.get('tid') or '')
    page = int(args.get('page') or 1)
    extend = args.get('extend') or {}
    if isinstance(extend, str):
        try:
            extend = json.loads(extend) if extend.strip() else {}
        except Exception:
            extend = {}
    data = None
    if hasattr(obj, 'categoryContent'):
        data = obj.categoryContent(tid, page, True, extend)
    elif hasattr(obj, 'category'):
        data = call_flex(obj.category, tid, page, extend)
    data = as_obj(data) or {}
    if isinstance(data, list):
        data = {'list': data}
    lst = [v for v in [norm_vod(site, x) for x in (data.get('list') or [])] if v]
    out = {
        'list': lst,
        'page': int(data.get('page') or page),
        'pagecount': int(data.get('pagecount') or data.get('page_count') or 1),
        'total': int(data.get('total') or len(lst)),
        'limit': int(data.get('limit') or len(lst) or 20),
    }
    return out


def act_detail(site, args):
    obj, kind, mod = get_spider(site)
    ids = args.get('ids')
    if isinstance(ids, (list, tuple)):
        ids = [str(x) for x in ids]
    else:
        ids = [s for s in str(ids or '').split(',') if s]
    data = None
    if hasattr(obj, 'detailContent'):
        data = obj.detailContent(ids)
    elif hasattr(obj, 'detail'):
        one = ids[0] if ids else ''
        data = call_flex(obj.detail, one)
    data = as_obj(data) or {}
    if isinstance(data, list):
        data = {'list': data}
    lst = [v for v in [norm_vod(site, x) for x in (data.get('list') or [])] if v]
    if not lst:
        raise ValueError('DETAIL_EMPTY: %s ids=%s' % (site.get('key'), ids))
    vod = lst[0]
    flags, order = split_play(vod.get('vod_play_from'), vod.get('vod_play_url'))
    # 有些 py spider 在 detail 里给 header
    src, eps = pick_episodes(flags, order)
    return {
        'vod': vod,
        'play_from': order,
        'episodes': eps,
        'episodes_src': src,
        'episodes_by_src': flags,
    }


def act_search(site, args):
    obj, kind, mod = get_spider(site)
    wd = str(args.get('wd') or '')
    quick = bool(args.get('quick'))
    data = None
    if hasattr(obj, 'searchContent'):
        data = call_flex(obj.searchContent, wd, quick)
    elif hasattr(obj, 'search'):
        data = call_flex(obj.search, wd)
    data = as_obj(data) or {}
    if isinstance(data, list):
        data = {'list': data}
    return {'list': [v for v in [norm_vod(site, x) for x in (data.get('list') or [])] if v]}


def act_play(site, args):
    obj, kind, mod = get_spider(site)
    flag = str(args.get('flag') or '')
    vid = str(args.get('id') or '')
    ep = args.get('ep')
    det = act_detail(site, {'ids': vid})
    flags = det.get('episodes_by_src') or {}
    order = det.get('play_from') or []
    group_flag, eps = pick_episodes(flags, order)
    if flag in flags:
        group_flag = flag
        eps = flags[flag]
    idx = 0
    try:
        idx = int(ep if ep is not None else 0)
    except Exception:
        idx = 0
    if idx < 0 or idx >= len(eps):
        idx = 0
    ep_obj = eps[idx] if eps else {'name': '', 'url': ''}
    url = ep_obj['url']
    out = {
        'site': site.get('key', ''),
        'vod_id': vid,
        'flag': group_flag,
        'ep': str(idx),
        'url': url,
        'type': guess_type(url),
        'headers': {},
        'play_url': '',
        'parse': 0,
        'engine': 'py',
        'name': ep_obj['name'],
    }
    # playerContent 优先（能拿到 header/parse）
    if hasattr(obj, 'playerContent') and url:
        try:
            pdata = obj.playerContent(group_flag, url, []) if _arity(obj.playerContent) >= 3 else call_flex(obj.playerContent, group_flag, url)
            pdata = as_obj(pdata) or {}
            if isinstance(pdata, dict):
                if pdata.get('url'):
                    out['url'] = str(pdata['url'])
                hdr = pdata.get('header') or pdata.get('headers')
                if isinstance(hdr, dict):
                    out['headers'] = hdr
                if pdata.get('parse') is not None:
                    out['parse'] = int(pdata.get('parse') or 0)
                if pdata.get('playUrl') or pdata.get('play_url'):
                    out['play_url'] = str(pdata.get('playUrl') or pdata.get('play_url'))
                if out['url']:
                    out['type'] = guess_type(out['url'])
        except Exception as e:
            log('playerContent 失败(回退 detail 集数地址)', e)
    return out


def guess_type(url):
    u = str(url or '').lower()
    if '.m3u8' in u:
        return 'm3u8'
    if '.mp4' in u:
        return 'mp4'
    if '.flv' in u:
        return 'flv'
    return 'proxy'


HANDLERS = {
    'init': act_init,
    'home': act_home,
    'category': act_category,
    'detail': act_detail,
    'search': act_search,
    'play': act_play,
}


def handle(req):
    rid = req.get('id')
    action = str(req.get('action') or '')
    site = req.get('site') or {}
    args = req.get('args') or {}
    if action not in HANDLERS:
        return {'id': rid, 'ok': False, 'error': {'code': 'BAD_REQUEST', 'message': '未知 action: ' + action}}
    try:
        data = HANDLERS[action](site, args)
        return {'id': rid, 'ok': True, 'data': data}
    except Exception as e:
        log('action=%s 失败: %s' % (action, traceback.format_exc()))
        return {'id': rid, 'ok': False,
                'error': {'code': 'ENGINE_ERROR', 'message': '%s: %s' % (type(e).__name__, e)}}


def main():
    log('py-host start pid=%s python=%s requests=%s' % (os.getpid(), sys.version.split()[0], REQUESTS_MODE))
    out = sys.stdout
    while True:
        line = sys.stdin.readline()
        if not line:
            break
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as e:
            out.write(json.dumps({'id': None, 'ok': False,
                                  'error': {'code': 'BAD_REQUEST', 'message': 'JSON 解析失败: %s' % e}}) + '\n')
            out.flush()
            continue
        resp = handle(req)
        try:
            out.write(json.dumps(resp, ensure_ascii=False, default=str) + '\n')
        except Exception as e:
            out.write(json.dumps({'id': resp.get('id'), 'ok': False,
                                  'error': {'code': 'ENGINE_ERROR', 'message': '响应序列化失败: %s' % e}}) + '\n')
        out.flush()
    log('py-host exit')


if __name__ == '__main__':
    main()
