// A membrane around the `dom` bridge for untrusted programs (the playground
// frame only; the site's own Lua pages get the raw bridge).
//
// Without it, a program can walk from any element to the window
// (el.ownerDocument.defaultView, event.view, ...) and from there call any
// built-in, and one long native call, a catastrophic RegExp say, freezes the
// whole tab: no timeout can fire while it runs. Behind the membrane every
// object the program touches is a proxy. Properties that lead to the window
// read as nil, the window itself never crosses, and functions coming back
// from the program are wrapped so the events they receive are proxies too.

// properties that lead out of the DOM tree to the window or its globals
const BLOCKED = new Set([
  "ownerDocument", "defaultView", "view", "getRootNode", "contentWindow", "contentDocument",
  "constructor", "__proto__", "prototype", "location", "opener", "parent", "top", "frames",
  "self", "globalThis", "window", "document", "composedPath", "ownerSVGElement",
  "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
]);

function makeMembrane(win) {
  const toProxy = new WeakMap();
  const toTarget = new WeakMap();

  function isWindowish(v) {
    return v === win || v === win.document || (typeof Window !== "undefined" && v instanceof Window);
  }

  // a value going into the program
  function wrap(v) {
    if (v === null || (typeof v !== "object" && typeof v !== "function")) return v;
    if (isWindowish(v)) return undefined;
    if (toTarget.has(v)) return v; // already a proxy
    if (typeof v === "function") return wrapFn(v, undefined);
    let p = toProxy.get(v);
    if (p) return p;
    p = new Proxy(v, {
      get(t, k) {
        if (typeof k === "symbol" || BLOCKED.has(k)) return undefined;
        const val = Reflect.get(t, k, t); // getters run against the real object
        return typeof val === "function" ? wrapFn(val, t) : wrap(val);
      },
      set(t, k, val) {
        if (typeof k === "symbol" || BLOCKED.has(k)) return true; // dropped silently
        return Reflect.set(t, k, inbound(val), t);
      },
      getPrototypeOf() { return null; },
      setPrototypeOf() { return false; },
      defineProperty() { return false; },
    });
    toProxy.set(v, p);
    toTarget.set(p, v);
    return p;
  }

  // a function the program may call: runs on the real object, with the real
  // arguments, and hands back a proxy
  function wrapFn(fn, self) {
    const w = function (...args) {
      return wrap(fn.apply(self, args.map(inbound)));
    };
    toTarget.set(w, fn);
    return w;
  }

  // a value coming out of the program, into the real DOM
  function inbound(v) {
    if (v === null || (typeof v !== "object" && typeof v !== "function")) return v;
    if (toTarget.has(v) && typeof v !== "function") return toTarget.get(v);
    if (typeof v === "function") {
      if (toTarget.has(v)) return toTarget.get(v); // one of our wrapped functions
      // the program's own function (a handler, a callback): whatever the DOM
      // passes it, an event say, arrives as a proxy
      return function (...args) {
        return inbound(v(...args.map(wrap)));
      };
    }
    return v;
  }

  return { wrap, inbound };
}

// The bridge with every value it hands out, and every callback it receives,
// passed through the membrane.
function guardBridge(bridge, win) {
  const m = makeMembrane(win);
  const out = {};
  for (const k of Object.keys(bridge)) {
    const f = bridge[k];
    out[k] = (...args) => m.wrap(f(...args.map(m.inbound)));
  }
  return out;
}

module.exports = { guardBridge, makeMembrane };
