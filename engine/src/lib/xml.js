'use strict';
// 极简 XML 解析器（零依赖）：够解析 TVBox CMS 的 xml 接口
// 返回 {name, attrs, children, text} 树

function decodeEntities(s) {
  if (!s) return '';
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(Number(d)); })
    .replace(/&amp;/g, '&');
}

function parseAttrs(str) {
  const attrs = {};
  const re = /([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m;
  while ((m = re.exec(str))) {
    attrs[m[1]] = decodeEntities(m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[5] || '');
  }
  return attrs;
}

// 返回根节点；输入非法时尽量容错返回已解析部分
function parseXml(input) {
  const src = String(input || '');
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!(?:DOCTYPE|doctype)[^>]*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))*)\s*(\/?)>/g;
  let lastIndex = 0;
  let m;
  const pushText = function (t) {
    if (!t) return;
    const txt = decodeEntities(t);
    if (txt.trim()) stack[stack.length - 1].text += txt;
  };
  while ((m = re.exec(src))) {
    if (m.index > lastIndex) pushText(src.slice(lastIndex, m.index));
    lastIndex = re.lastIndex;
    const raw = m[0];
    if (raw.startsWith('<!--') || raw.startsWith('<?') || raw.startsWith('<!DOCTYPE') || raw.startsWith('<!doctype')) continue;
    if (raw.startsWith('<![CDATA[')) {
      pushText(raw.slice(9, -3));
      continue;
    }
    if (m[1]) {
      // 关闭标签
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].name === m[1]) { stack.length = i; break; }
      }
      continue;
    }
    const node = { name: m[2], attrs: parseAttrs(m[3] || ''), children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!m[4]) stack.push(node); // 非自闭合
  }
  if (lastIndex < src.length) pushText(src.slice(lastIndex));
  return root;
}

function findAll(node, name, out) {
  out = out || [];
  if (!node) return out;
  if (node.name === name) out.push(node);
  (node.children || []).forEach(function (c) { findAll(c, name, out); });
  return out;
}

function getText(node) {
  if (!node) return '';
  let t = node.text || '';
  (node.children || []).forEach(function (c) { t += getText(c); });
  return t.trim();
}

module.exports = { parseXml, findAll, getText, decodeEntities };
