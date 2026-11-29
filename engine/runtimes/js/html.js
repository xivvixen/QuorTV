'use strict';
// engines/js/html.js —— 轻量 HTML 解析 + 选择器（零第三方依赖）
// 语法支持：tag / .class / #id / tag.class / [attr] / [attr=val] / [attr^=v] / [attr*=v] / [attr$=v] / *
//           后代（空格）、子元素（>）、逗号分组
//           伪类：:eq(n) :first :last :contains(text) :has-text(text) :nth-child(n) :nth-of-type(n)
// TVBox 规则：'div.item&&Text'、'div.list&&li&&a&&href'、'a.x@href'、'div.x&&Text||span.y&&Text'

const VOID = ['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'];
const RAWTEXT = ['script','style','textarea'];

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '\u00a9', hellip: '\u2026', mdash: '\u2014', ndash: '\u2013', middot: '\u00b7', ldquo: '\u201c', rdquo: '\u201d', lsquo: '\u2018', rsquo: '\u2019' };

function decodeEntities(s) {
  if (!s || s.indexOf('&') < 0) return s;
  return s.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, function (m, e) {
    if (e.charAt(0) === '#') {
      var cp = (e.charAt(1) === 'x' || e.charAt(1) === 'X') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch (err) { return m; }
    }
    var v = ENT[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

function attrParse(src) {
  var attrs = {};
  if (!src) return attrs;
  var re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  var m;
  while ((m = re.exec(src))) {
    var k = m[1].toLowerCase();
    var v = m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : (m[5] !== undefined ? m[5] : ''));
    if (attrs[k] === undefined) attrs[k] = decodeEntities(v);
  }
  return attrs;
}

function Node(type, name, attrs, html, start) {
  this.type = type;
  this.name = name || '';
  this.attrs = attrs || {};
  this.children = [];
  this.parent = null;
  this.html = html;
  this.start = start || 0;
  this.innerStart = 0;
  this.end = 0;
  this.raw = '';
}

Node.prototype.attr = function (k) { return this.attrs[String(k).toLowerCase()] || ''; };
Node.prototype.outerHtml = function () { return this.html.slice(this.start, this.end); };
Node.prototype.innerHtml = function () { return this.html.slice(this.innerStart, this.end); };
Node.prototype.text = function () {
  if (this.type === 'text') return this.raw;
  var out = '';
  for (var i = 0; i < this.children.length; i++) {
    var c = this.children[i];
    out += (c.type === 'text') ? c.raw : c.text();
  }
  return out;
};
Node.prototype.cleanText = function () { return decodeEntities(this.text()).replace(/\s+/g, ' ').trim(); };

const TAG_RE = /<!--([\s\S]*?)-->|<!\[CDATA\[([\s\S]*?)\]\]>|<!([^>]*)>|<\/([a-zA-Z][^\s>\/]*)\s*>|<([a-zA-Z][^\s\/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;

function parse(html) {
  html = String(html == null ? '' : html);
  var root = new Node('tag', '#root', {}, html, 0);
  root.innerStart = 0;
  var stack = [root];
  var last = 0;
  var m;
  TAG_RE.lastIndex = 0;

  function pushText(str, at, parent) {
    if (!str) return;
    var t = new Node('text', '', {}, html, at);
    t.raw = str;
    t.end = at + str.length;
    t.innerStart = t.start;
    t.parent = parent;
    parent.children.push(t);
  }

  while ((m = TAG_RE.exec(html))) {
    var at = m.index;
    if (at > last) pushText(html.slice(last, at), last, stack[stack.length - 1]);
    last = TAG_RE.lastIndex;
    if (m[1] !== undefined || m[2] !== undefined || m[3] !== undefined) continue;

    if (m[4] !== undefined) {
      var closeName = m[4].toLowerCase();
      for (var i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === closeName) {
          stack[i].end = TAG_RE.lastIndex;
          stack.length = i;
          break;
        }
      }
      continue;
    }

    var rawAttrs = m[6] || '';
    var selfClose = /\/\s*$/.test(rawAttrs);
    var name = m[5].toLowerCase();
    var node = new Node('tag', name, attrParse(rawAttrs), html, at);
    node.innerStart = TAG_RE.lastIndex;
    node.parent = stack[stack.length - 1];
    node.parent.children.push(node);

    if (VOID.indexOf(name) >= 0 || selfClose) { node.end = TAG_RE.lastIndex; continue; }

    if (RAWTEXT.indexOf(name) >= 0) {
      var endRe = new RegExp('</' + name + '\\s*>', 'i');
      var rest = html.slice(TAG_RE.lastIndex);
      var mm = endRe.exec(rest);
      if (mm) {
        var textEnd = TAG_RE.lastIndex + mm.index;
        if (textEnd > TAG_RE.lastIndex) pushText(html.slice(TAG_RE.lastIndex, textEnd), TAG_RE.lastIndex, node);
        node.end = textEnd + mm[0].length;
        TAG_RE.lastIndex = node.end;
        last = node.end;
        continue;
      }
    }
    stack.push(node);
  }
  if (html.length > last) pushText(html.slice(last), last, stack[stack.length - 1]);
  for (var j = 1; j < stack.length; j++) if (!stack[j].end) stack[j].end = html.length;
  root.end = html.length;
  return root;
}

const ATTR_NAMES = ['href','src','title','alt','class','id','style','name','value','type','data','data-src','data-original','data-original-src','data-id','data-vid','data-url','data-href','data-title','data-name','data-pic','data-type','data-key','onclick','target','rel','width','height','poster','datetime','content','lang','role','action','method','for','placeholder','colspan','rowspan'];

const COMPOUND_RE = /([a-zA-Z][a-zA-Z0-9-]*|\*)|#([-\w\u4e00-\u9fa5]+)|\.([-\w\u4e00-\u9fa5]+)|\[\s*([-\w:]+)\s*(?:([~^$*|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]*)))?\s*\]|:([-\w]+)(?:\(\s*("([^"]*)"|'([^']*)'|([^)]*))\s*\))?/g;

function parseCompound(s) {
  var c = { tag: '', classes: [], id: '', attrs: [], pseudos: [], star: false };
  COMPOUND_RE.lastIndex = 0;
  var m;
  while ((m = COMPOUND_RE.exec(s))) {
    if (m[1] !== undefined) { if (m[1] === '*') c.star = true; else c.tag = m[1].toLowerCase(); }
    else if (m[2] !== undefined) c.id = m[2];
    else if (m[3] !== undefined) c.classes.push(m[3]);
    else if (m[4] !== undefined) {
      var val = m[6] !== undefined ? m[6] : (m[7] !== undefined ? m[7] : (m[8] !== undefined ? m[8] : null));
      c.attrs.push({ name: m[4].toLowerCase(), op: m[5] || '', val: val });
    } else if (m[9] !== undefined) {
      var pv = m[11] !== undefined ? m[11] : (m[12] !== undefined ? m[12] : (m[13] !== undefined ? m[13].trim() : null));
      c.pseudos.push({ name: m[9].toLowerCase(), val: pv });
    }
  }
  return c;
}

function splitTop(s, sep) {
  var out = [], depth = 0, cur = '', q = null;
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && s.substr(i, sep.length) === sep) { out.push(cur); cur = ''; i += sep.length - 1; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

function parseSelector(sel) {
  var groups = [];
  var alts = splitTop(String(sel || ''), ',');
  for (var g = 0; g < alts.length; g++) {
    var part = alts[g].trim();
    if (!part) continue;
    var chain = [];
    var tokens = part.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(function (x) { return x !== ''; });
    var comb = ' ';
    for (var t = 0; t < tokens.length; t++) {
      var tok = tokens[t];
      if (tok === '>') { comb = '>'; continue; }
      chain.push({ comb: comb, comp: parseCompound(tok) });
      comb = ' ';
    }
    if (chain.length) groups.push(chain);
  }
  return groups;
}

function matchCompound(node, c) {
  if (node.type !== 'tag') return false;
  if (c.tag && node.name !== c.tag) return false;
  if (c.id && node.attrs.id !== c.id) return false;
  if (c.classes.length) {
    var cls = ' ' + (node.attrs['class'] || '') + ' ';
    for (var i = 0; i < c.classes.length; i++) if (cls.indexOf(' ' + c.classes[i] + ' ') < 0) return false;
  }
  for (var a = 0; a < c.attrs.length; a++) {
    var at = c.attrs[a], v = node.attrs[at.name];
    if (v === undefined) return false;
    if (!at.op) continue;
    var target = at.val == null ? '' : at.val;
    if (at.op === '=' && v !== target) return false;
    if (at.op === '^=' && v.indexOf(target) !== 0) return false;
    if (at.op === '$=' && (v.length < target.length || v.slice(-target.length) !== target)) return false;
    if (at.op === '*=' && v.indexOf(target) < 0) return false;
    if (at.op === '~=' && (' ' + v + ' ').indexOf(' ' + target + ' ') < 0) return false;
    if (at.op === '|=' && v !== target && v.indexOf(target + '-') !== 0) return false;
  }
  for (var p = 0; p < c.pseudos.length; p++) {
    var ps = c.pseudos[p];
    var pn = ps.name;
    if (pn === 'first' || pn === 'last' || pn === 'eq' || pn === 'nth-child' || pn === 'nth-of-type') continue;
    if (pn === 'contains' || pn === 'has-text') { if (node.cleanText().indexOf(ps.val || '') < 0) return false; }
    if (pn === 'not') { if (matchCompound(node, parseCompound(ps.val || ''))) return false; }
  }
  return true;
}

function matchChain(node, chain, idx) {
  if (!matchCompound(node, chain[idx].comp)) return false;
  if (idx === 0) return true;
  if (chain[idx].comb === '>') {
    return (node.parent && node.parent.type === 'tag') ? matchChain(node.parent, chain, idx - 1) : false;
  }
  var p = node.parent;
  while (p && p.type === 'tag' && p.name !== '#root') {
    if (matchChain(p, chain, idx - 1)) return true;
    p = p.parent;
  }
  return false;
}

function walk(node, out) {
  for (var i = 0; i < node.children.length; i++) {
    var c = node.children[i];
    if (c.type !== 'tag') continue;
    out.push(c);
    walk(c, out);
  }
  return out;
}

function isNodeLike(v) {
  return !!v && typeof v === 'object' && typeof v.type === 'string' && Array.isArray(v.children);
}

function selectAll(root, selector) {
  if (!root) return [];
  if (root.__flatCache && root.__flatCacheHtml === root.html) { /* reuse */ }
  if (!root.__flat) root.__flat = walk(root, []);
  // 与 TVBox 字符串语义对齐：pdfh/pd 传进来的若是元素节点，按 outerHtml 重新解析后
  // 该元素本身也会成为候选（否则 pdfh(aNode,'a&&Text') 永远空）。
  var nodes = (root.type === 'tag' && root.name !== '#root') ? [root].concat(root.__flat) : root.__flat;
  var groups = parseSelector(selector);
  var seen = [], out = [];
  for (var g = 0; g < groups.length; g++) {
    var chain = groups[g];
    var lastComp = chain[chain.length - 1].comp;
    var all = [];
    for (var i = 0; i < nodes.length; i++) if (matchChain(nodes[i], chain, chain.length - 1)) all.push(nodes[i]);
    for (var pi = 0; pi < lastComp.pseudos.length; pi++) {
      var ps = lastComp.pseudos[pi];
      var n = parseInt(ps.val, 10);
      if (ps.name === 'first') all = all.slice(0, 1);
      else if (ps.name === 'last') all = all.slice(-1);
      else if (ps.name === 'eq') all = (n < 0) ? all.slice(n) : (all[n] ? [all[n]] : []);
      else if (ps.name === 'nth-child' || ps.name === 'nth-of-type') {
        all = all.filter(function (nd) {
          var sib = nd.parent ? nd.parent.children.filter(function (x) { return x.type === 'tag'; }) : [];
          if (ps.name === 'nth-of-type') sib = sib.filter(function (x) { return x.name === nd.name; });
          return sib.indexOf(nd) + 1 === n;
        });
      }
    }
    for (var j = 0; j < all.length; j++) if (seen.indexOf(all[j]) < 0) { seen.push(all[j]); out.push(all[j]); }
  }
  for (var q = 0; q < out.length; q++) markNode(out[q]);
  return out;
}

function select(root, selector) { var r = selectAll(root, selector); return r.length ? r[0] : null; }

function parseRule(rule) {
  rule = String(rule == null ? '' : rule).trim();
  var pipe = splitTop(rule, '||');
  if (pipe.length > 1) return { alt: pipe.map(function (r) { return r.trim(); }).filter(Boolean) };
  var at = null;
  if (rule.indexOf('&&') < 0) {
    var mAt = rule.match(/^(.*?)@([-\w:]+)$/);
    if (mAt) { rule = mAt[1]; at = mAt[2]; }
  }
  var steps = splitTop(rule, '&&').map(function (s) { return s.trim(); }).filter(function (s) { return s !== ''; });
  var key = at || null;
  if (!key && steps.length > 1) {
    var lastTok = steps[steps.length - 1];
    var lo = lastTok.toLowerCase();
    if (lo === 'text') { key = 'Text'; steps.pop(); }
    else if (lo === 'html' || lo === 'innerhtml') { key = 'html'; steps.pop(); }
    else if (lo === 'outerhtml') { key = 'outerHtml'; steps.pop(); }
    else if (ATTR_NAMES.indexOf(lo) >= 0) { key = lo; steps.pop(); }
    else if (/^[-\w]+$/.test(lastTok) && !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(lastTok)) { key = lastTok; steps.pop(); }
  }
  // 只有一个 token 的规则：可能本身就是取值键（'Text' / 'href' / 'data-src' / 'html'），
  // 也可能是个裸选择器（'a'）。前一种要把它当 key 而不是选择器，否则 pdfh(node,'href') 会去
  // 找名为 href 的标签并退回节点文本（实测踩到：class_parse 第三段 'a&&href' 拆出的 'href'）。
  if (!key && steps.length === 1) {
    var only = String(steps[0]).toLowerCase();
    if (only === 'text' || only === 'html' || only === 'innerhtml' || only === 'outerhtml' || ATTR_NAMES.indexOf(only) >= 0) {
      key = only === 'outerhtml' ? 'outerHtml' : only;
      steps = [];
    } else {
      key = 'Text';
    }
  }
  return { steps: steps, key: key };
}

function extractFrom(node, key) {
  if (!node) return '';
  var k = String(key || 'Text');
  var lk = k.toLowerCase();
  if (lk === 'text') return node.cleanText();
  if (lk === 'html' || lk === 'innerhtml') return node.innerHtml();
  if (lk === 'outerhtml') return node.outerHtml();
  var v = node.attrs[lk];
  return v === undefined ? '' : v;
}

function runSteps(rootNode, steps) {
  var cur = [rootNode];
  for (var s = 0; s < steps.length; s++) {
    var next = [];
    for (var c = 0; c < cur.length; c++) {
      var found = selectAll(cur[c], steps[s]);
      for (var j = 0; j < found.length; j++) next.push(found[j]);
    }
    cur = next;
    if (!cur.length) return [];
  }
  return cur;
}

function pdfa(html, rule) {
  var rootNode = isNodeLike(html) ? html : parse(html);
  if (isNodeLike(rootNode) && !rootNode.__flat) rootNode.__flat = walk(rootNode, []);
  var r = parseRule(rule);
  if (r.alt) {
    for (var i = 0; i < r.alt.length; i++) { var v = pdfa(rootNode, r.alt[i]); if (v && v.length) return v; }
    return [];
  }
  var steps = (r.steps && r.steps.length) ? r.steps : ['*'];
  var nodes = runSteps(rootNode, steps);
  return nodes.map(function (nd) { return extractFrom(nd, r.key || 'outerHtml'); });
}

function pdfh(html, rule, baseUrl) {
  var rootNode = isNodeLike(html) ? html : parse(html);
  if (isNodeLike(rootNode) && !rootNode.__flat) rootNode.__flat = walk(rootNode, []);
  var r = parseRule(rule);
  if (r.alt) {
    for (var i = 0; i < r.alt.length; i++) { var v = pdfh(rootNode, r.alt[i], baseUrl); if (v) return v; }
    return '';
  }
  var steps = (r.steps && r.steps.length) ? r.steps : ['*'];
  var nodes = runSteps(rootNode, steps);
  if (!nodes.length) return '';
  var val = extractFrom(nodes[0], r.key || 'Text');
  if (baseUrl && val) {
    if (/^\/\//.test(val)) val = 'https:' + val;
    else if (/^\/[^\/]/.test(val)) val = String(baseUrl).replace(/\/+$/, '') + val;
  }
  return val;
}

function pd(html, rule) { return pdfh(html, rule); }

function cleanHtml(s) {
  return String(s == null ? '' : s)
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
}

function isJson(s) {
  s = String(s || '').trim();
  if (!s) return false;
  if (s.charAt(0) !== '{' && s.charAt(0) !== '[') return false;
  try { JSON.parse(s); return true; } catch (err) { return false; }
}

function pdJson(obj, path) {
  if (obj == null) return '';
  if (typeof obj === 'string') { try { obj = JSON.parse(obj); } catch (err) { return ''; } }
  path = String(path || '').replace(/^json:/i, '').trim();
  if (!path || path === '*') return obj;
  var parts = [];
  path.split('.').forEach(function (seg) {
    if (!seg) return;
    var re = /([^\[\]]+)|\[(\d+)\]/g, m;
    while ((m = re.exec(seg))) parts.push(m[1] !== undefined ? m[1] : Number(m[2]));
  });
  var cur = obj;
  for (var i = 0; i < parts.length; i++) { if (cur == null) return ''; cur = cur[parts[i]]; }
  return cur == null ? '' : cur;
}

function markNode(n) { if (n && !n.__isNode) Object.defineProperty(n, '__isNode', { value: true, enumerable: false }); return n; }

module.exports = { parse, select, selectAll, pdfa, pdfh, pd, isNodeLike, parseRule, attrParse, decodeEntities, cleanHtml, isJson, pdJson, markNode, ATTR_NAMES };