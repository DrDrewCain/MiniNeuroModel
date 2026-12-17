class FakeNode {
  parent = null;
  remove() { this.parent?.removeChild(this); }
}

class FakeText extends FakeNode {
  constructor(text) { super(); this.data = String(text); }
  get textContent() { return this.data; }
}

class FakeElement extends FakeNode {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.dataset = {};
    this.style = {};
    this.attributes = new Map();
    this.hidden = false;
    this.className = "";
    this.id = "";
    this.scrollHeight = 0;
    this.scrollTop = 0;
    this.clientHeight = 0;
    const element = this;
    this.classList = {
      contains: name => element.className.split(" ").includes(name),
      toggle(name, force) {
        const names = new Set(element.className.split(" ").filter(Boolean));
        const on = force ?? !names.has(name);
        if (on) names.add(name); else names.delete(name);
        element.className = [...names].join(" ");
        return on;
      }
    };
  }
  get children() { return this.childNodes.filter(node => node instanceof FakeElement); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get firstElementChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get textContent() { return this.childNodes.map(node => node.textContent).join(""); }
  set textContent(text) { this.replaceChildren(new FakeText(text)); }
  set innerHTML(html) { this.replaceChildren(); }
  append(...nodes) { for (const node of nodes) this.appendChild(typeof node === "string" ? new FakeText(node) : node); }
  appendChild(node) { node.remove(); node.parent = this; this.childNodes.push(node); return node; }
  insertBefore(node, before) {
    node.remove();
    node.parent = this;
    const at = before ? this.childNodes.indexOf(before) : -1;
    if (at < 0) this.childNodes.push(node); else this.childNodes.splice(at, 0, node);
    return node;
  }
  removeChild(node) { const at = this.childNodes.indexOf(node); if (at >= 0) this.childNodes.splice(at, 1); node.parent = null; return node; }
  replaceChildren(...nodes) { for (const node of [...this.childNodes]) this.removeChild(node); this.append(...nodes); }
  replaceWith(node) { this.parent?.insertBefore(node, this); this.remove(); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  contains(node) { for (let at = node; at; at = at.parent) if (at === this) return true; return false; }
  matches(selector) { const [tag, ...classes] = selector.split("."); return (!tag || this.tagName === tag.toUpperCase()) && classes.every(name => this.classList.contains(name)); }
  querySelectorAll(selector) { const found = []; const walk = element => { for (const child of element.children) { if (child.matches(selector)) found.push(child); walk(child); } }; walk(this); return found; }
  addEventListener() {}
  focus() {}
}

export function withFakeDom(run) {
  const head = new FakeElement("head"), frames = [];
  const fakes = {
    document: {head, activeElement: null, createElement: tag => new FakeElement(tag), createElementNS: (space, tag) => new FakeElement(tag),
      createTextNode: text => new FakeText(text), getElementById: id => head.children.find(element => element.id === id) ?? null},
    MutationObserver: class { observe() {} },
    requestAnimationFrame: frame => frames.push(frame),
    cancelAnimationFrame: () => {},
    setInterval: () => 0,
    clearInterval: () => {}
  };
  const kept = Object.fromEntries(Object.keys(fakes).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(fakes)) Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
  try {
    return run({root: new FakeElement("div"), frames});
  } finally {
    for (const [name, descriptor] of Object.entries(kept)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}
