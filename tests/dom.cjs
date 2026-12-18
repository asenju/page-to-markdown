// Small DOM surface for the extractor and injected listener. No browser dependencies.
function el(tagName, parts = [], attrs = {}) {
  const childNodes = parts.map(part => typeof part === "string" ? { nodeType: 3, nodeValue: part } : part);
  const node = {
    nodeType: 1, tagName, childNodes, parentElement: null, children: childNodes.filter(n => n.nodeType === 1),
    getAttribute: name => attrs[name] ?? null,
    get textContent() { return childNodes.map(n => n.nodeValue ?? n.textContent).join(""); },
    get innerText() { return childNodes.map(n => n.nodeValue ?? n.innerText).join("\n"); },
    contains(n) { return n === this || this.children.some(child => child.contains(n)); },
    closest(tag) { return tag.toUpperCase() === tagName ? this : this.parentElement?.closest(tag); },
    querySelectorAll(selector) {
      const tags = selector.toUpperCase().split(/,\s*/);
      return this.children.flatMap(child => [
        ...(tags.includes(child.tagName) ? [child] : []), ...child.querySelectorAll(selector)
      ]);
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  };
  for (const child of childNodes) child.parentElement = node;
  return node;
}
module.exports = { el };
