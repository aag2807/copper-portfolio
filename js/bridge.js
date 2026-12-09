// The `dom` global Lua pages get (declared for Lunar in js/lunar/types/dom.d.lunar).
// root: scope mount/query to one element (a selector that isn't found inside
// it mounts into the root itself). onError: report handler errors instead of
// throwing them into the page.
function makeBridge({ root = null, onError = null } = {}) {
  const find = (sel) => (root ? root.querySelector(sel) : document.querySelector(sel));
  return {
    create: (tag) => document.createElement(tag),
    text: (s) => document.createTextNode(s),
    append: (p, c) => p.appendChild(c),
    setAttr: (el, k, v) => el.setAttribute(k, v),
    setText: (n, t) => {
      n.nodeValue = t;
    },
    clear: (el) => el.replaceChildren(),
    on: (el, evt, fn) =>
      el.addEventListener(
        evt,
        onError
          ? (e) => {
              try {
                fn(e);
              } catch (err) {
                onError(err);
              }
            }
          : fn,
      ),
    mount: (el, sel) => (find(sel) || root || document.body).appendChild(el),
    query: (sel) => find(sel),
  };
}

module.exports = { makeBridge };
