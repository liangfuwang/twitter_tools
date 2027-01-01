const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./helpers");

// Minimal element for the nav-label tests: children, :scope > .tt-nav-label lookup, append/remove.
function fakeEl(props = {}) {
  const el = {
    className: "", textContent: "", style: {}, children: [], attrs: {}, ...props,
    get firstElementChild() { return this.children[0] || null; },
    getAttribute(key) { return this.attrs[key] ?? null; },
    append(child) { child.parent = this; this.children.push(child); },
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    querySelector(selector) {
      if (selector === ":scope > .tt-nav-label") return this.children.find(c => c.className === "tt-nav-label") || null;
      if (selector === "svg") return this.svg || null;
      return null;
    },
  };
  for (const child of el.children) child.parent = el;
  return el;
}

function navItem(aria, extraPillChildren = []) {
  const pill = fakeEl({ svg: { color: "rgb(1, 2, 3)" }, children: [fakeEl({ className: "icon" }), ...extraPillChildren] });
  return fakeEl({ attrs: { "aria-label": aria }, children: [pill] });
}

function setup(withText, page = {}) {
  const links = new Map();
  class Link {
    constructor() {
      this.attrs = { "data-testid": "AppTabBar_Explore_Link", "aria-current": "page" };
      this.firstElementChild = { style: {}, children: [{ className: "icon" }, ...(withText ? [{ className: "label" }] : [])] };
      this.text = withText ? { textContent: "探索", setAttribute(k, v) { this[k] = v; } } : null;
      this.classList = { remove() {} };
      this.path = { setAttribute: (key, value) => { this.icon = value; } };
      this.events = {};
    }
    cloneNode() { const copy = new Link(); copy.firstElementChild.children = [...this.firstElementChild.children]; return copy; }
    querySelectorAll() { return []; }
    querySelector(selector) { return selector === "svg path" ? this.path : this.text; }
    getAttribute(key) { return this.attrs[key]; }
    setAttribute(key, value) { this.attrs[key] = value; }
    removeAttribute(key) { delete this.attrs[key]; }
    addEventListener(key, value) { this.events[key] = value; }
    remove() { links.delete(this.attrs["data-tt-inject"]); }
  }
  const template = new Link();
  const nav = { children: page.navItems || [], closest: s => page.modern && s === "[data-app-frame-nav]", querySelector(selector) {
    if (selector.includes(page.modern ? "/explore" : "Explore_Link")) return template;
    if (selector.includes(page.modern ? "xds-menu-trigger" : "More_Menu")) return { before: link => links.set(link.attrs["data-tt-inject"], link) };
    if (selector.includes(page.modern ? "icon-person" : "Profile_Link")) return { getAttribute: () => page.modern ? page.profile : "/viewer" };
    return links.get(/data-tt-inject="([^"]+)"/.exec(selector)?.[1]) || null;
  } };
  const defaults = { navLists: true, hideBadges: false };
  const runtime = { id: "test" };
  const observer = { disconnected: false };
  const { ttApply, ttInject } = load("src/content.js", ["ttApply", "ttInject"], {
    TT_DEFAULTS: defaults,
    TT_SECTIONS: [{ options: [{ key: "navLists", label: "列表", inject: "{user}/lists" }] }],
    ttNavLabel: item => item.aria,
    ttLoadSettings: () => new Promise(() => {}),
    document: {
      documentElement: { classList: { toggle() {} }, style: { setProperty: (key, value) => (page.vars ||= []).push([key, value]) } },
      body: page.body,
      createElement: () => fakeEl(),
      querySelector: () => nav,
    },
    chrome: { runtime, storage: { onChanged: { addListener() {} } } },
    ttAlive: load("src/settings.js", ["ttAlive"], { chrome: { runtime } }).ttAlive,
    requestAnimationFrame: fn => fn(),
    MutationObserver: class { constructor(fn) { observer.fire = fn; } observe() {} disconnect() { observer.disconnected = true; } },
    getComputedStyle: el => { assert.ok(el); return { color: el.color || "rgb(15, 20, 25)", backgroundColor: el.bg }; },
  });
  return {
    links, runtime, observer, apply: ttApply, template,
    show: () => ttApply({ ...defaults, navLists: false }), hide: () => ttApply(defaults), inject: ttInject,
  };
}

for (const withText of [false, true]) {
  test(`list shortcut supports ${withText ? "labelled" : "icon-only"} native navigation`, () => {
    const env = setup(withText);
    env.show();
    const link = env.links.get("navLists");
    assert.ok(link);
    assert.equal(link.attrs.href, "/viewer/lists");
    assert.equal(link.attrs["aria-label"], "列表");
    assert.equal(link.attrs["data-testid"], undefined);
    assert.equal(link.attrs["aria-current"], undefined);
    if (withText) assert.equal(link.text.textContent, "列表");
    assert.doesNotThrow(() => link.events.mouseenter());
    assert.match(link.firstElementChild.style.backgroundColor, /10%/);
    env.inject();
    assert.equal(env.links.size, 1);
    env.links.clear(); // X replaces the navigation tree.
    env.inject();
    assert.equal(env.links.size, 1);
    env.hide();
    assert.equal(env.links.size, 0);
  });
}

test("an orphaned copy after an extension reload stops re-injecting with its stale settings", () => {
  const env = setup(false);
  env.show();
  env.links.clear(); // The new copy removed the link after the setting changed.
  delete env.runtime.id;
  env.observer.fire();
  assert.equal(env.observer.disconnected, true);
  assert.equal(env.links.size, 0);
});

test("portrait focus gives the overlaid nav the page background and rewrites it only when it changes", () => {
  const page = { body: { bg: "rgb(255, 255, 255)" } };
  const env = setup(false, page);
  env.apply({ navLists: true, portraitFocus: false });
  assert.equal(page.vars, undefined); // Off: no style writes.
  env.apply({ navLists: true, portraitFocus: true });
  assert.deepEqual(page.vars, [["--tt-page-bg", "rgb(255, 255, 255)"]]);
  env.observer.fire();
  assert.equal(page.vars.length, 1);
  page.body.bg = "rgb(21, 32, 43)"; // X switched to the dim theme.
  env.observer.fire();
  assert.deepEqual(page.vars.at(-1), ["--tt-page-bg", "rgb(21, 32, 43)"]);
});

test("portrait focus tolerates running before <body> exists", () => {
  const page = {};
  const env = setup(false, page);
  assert.doesNotThrow(() => env.apply({ navLists: true, portraitFocus: true }));
  assert.equal(page.vars, undefined);
});

test("portrait focus labels icon-only nav items, keeps X's own labels, and removes ours when turned off", () => {
  const icon = navItem("主页");
  const labelled = navItem("探索", [fakeEl({ className: "native-label" })]);
  const page = { navItems: [icon, labelled] };
  const env = setup(false, page);
  env.apply({ navLists: true, portraitFocus: true });
  const label = icon.firstElementChild.querySelector(":scope > .tt-nav-label");
  assert.equal(label.textContent, "主页");
  assert.equal(label.style.color, "rgb(1, 2, 3)");
  assert.equal(labelled.firstElementChild.querySelector(":scope > .tt-nav-label"), null);
  env.observer.fire(); // Re-scan after a mutation is a no-op.
  assert.equal(icon.firstElementChild.children.length, 2);
  env.apply({ navLists: true, portraitFocus: false });
  assert.equal(icon.firstElementChild.querySelector(":scope > .tt-nav-label"), null);
});

test("an injected shortcut is copied again when X switches between labelled and icon-only navigation", () => {
  const env = setup(true); // Copied while X showed the labelled nav.
  env.show();
  const first = env.links.get("navLists");
  env.inject();
  assert.equal(env.links.get("navLists"), first); // Same layout: kept.
  env.template.firstElementChild.children = [{ className: "icon" }]; // X switched to icon-only.
  env.inject();
  const second = env.links.get("navLists");
  assert.notEqual(second, first);
  assert.equal(second.firstElementChild.children.length, 1);
  env.inject();
  assert.equal(env.links.get("navLists"), second);
});

test("app-frame shortcuts update when the viewer changes and never use an unknown profile", () => {
  const page = { modern: true, profile: "/first" };
  const env = setup(true, page);
  env.show();
  const first = env.links.get("navLists");
  assert.equal(first.text["data-label"], "列表");
  assert.equal(first.text.textContent, "列表");
  assert.equal(first.attrs.href, "/first/lists");
  assert.equal(first.events.click, undefined);
  env.inject();
  assert.equal(env.links.get("navLists"), first);
  page.profile = "/next";
  env.observer.fire();
  assert.equal(env.links.get("navLists").attrs.href, "/next/lists");
  page.profile = null;
  env.observer.fire();
  assert.equal(env.links.size, 0);
  page.profile = "/not/a/profile";
  env.observer.fire();
  assert.equal(env.links.size, 0);
});

test("app-frame widening and portrait focus both lift the independent virtualized timeline cap", () => {
  const css = require("node:fs").readFileSync(require("node:path").join(__dirname, "../src/content.css"), "utf8");
  for (const [key, width] of [["widenTimeline", "900px"], ["portraitFocus", "100%"]]) {
    const selector = "html.tt-" + key + " [data-app-frame] {";
    const rule = css.split(selector)[1]?.split("}")[0];
    assert.ok(rule?.includes("--x-main-column-width: " + width), key + " outer column");
    assert.ok(rule.includes("--x-timeline-max-width: 100%"), key + " inner list");
  }
});
