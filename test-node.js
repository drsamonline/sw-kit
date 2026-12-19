/* sw-kit's own suite: the precache it derives, the cache name it derives from that
 * list, and the three ways check() can catch a committed worker out of step.
 *
 *   node test-node.js
 */
"use strict";
var path = require("path"), fs = require("fs"), os = require("os"), vm = require("vm");
var SW = require(path.join(__dirname, "sw-kit.js"));
var T = require(path.join(__dirname, "test-kit.js"));
var t = T.create({ name: "sw-kit" });

var TMP = path.join(os.tmpdir(), "sw-kit-test-" + process.pid);
function rm(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch (e) { } }
function put(root, rel, body) {
  var abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}
rm(TMP);

var APP = path.join(TMP, "app");
put(APP, "index.html", "<!doctype html><title>app</title>");
put(APP, "docs/index.html", "<!doctype html><title>landing</title>");
put(APP, "docs/app.js", "window.app = true;\n");
put(APP, "docs/theme.css", "body{background:#f7f2e9}\n");
put(APP, "icons/icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
put(APP, "fonts/x.woff2", "binary-ish");
put(APP, "manifest.webmanifest", "{}");
put(APP, ".hidden/secret.js", "nope");
put(APP, ".dotfile.js", "nope");
put(APP, "tests/page-smoke.js", "nope");
put(APP, "tools/thing.py", "nope");
put(APP, "notes.txt", "not a shell file");
put(APP, "screenshots/big.png", Buffer.alloc(300 * 1024, 7));

/* ---------- precache: what a shell is ---------- */

var list = SW.precache({ root: APP, maxBytes: 262144 });
t.ok("precache keeps the pages", list.required.indexOf("./docs/index.html") !== -1, JSON.stringify(list.required));
t.ok("precache keeps the scripts and styles", list.required.indexOf("./docs/app.js") !== -1 && list.required.indexOf("./docs/theme.css") !== -1);
t.ok("precache keeps the icons, fonts and manifest", ["./icons/icon.svg", "./fonts/x.woff2", "./manifest.webmanifest"].every(function (p) { return list.required.indexOf(p) !== -1; }));
t.ok("precache skips a dot directory", list.required.every(function (p) { return p.indexOf(".hidden") === -1; }));
t.ok("precache skips a dot file", list.required.indexOf("./.dotfile.js") === -1);
t.ok("precache skips tests and tools", list.required.every(function (p) { return p.indexOf("tests/") === -1 && p.indexOf("tools/") === -1; }));
t.ok("precache skips a file that is not part of a shell", list.required.indexOf("./notes.txt") === -1);
t.eq("a large file goes to the optional list", list.optional, ["./screenshots/big.png"]);
t.eq("the required list is sorted", list.required, list.required.slice().sort());

var excluded = SW.precache({ root: APP, exclude: ["screenshots", /\.woff2$/] });
t.ok("precache honours an exclude prefix", excluded.optional.length === 0 && excluded.required.every(function (p) { return p.indexOf("fonts/") === -1; }));

/* ---------- the cache name is derived, not remembered ---------- */

var withVersion = SW.cacheVersion(list, "1.58.0");
t.ok("the cache version is short and prefixed", /^v[0-9a-f]{8}$/.test(withVersion), withVersion);
t.eq("the same tree gives the same cache version", SW.cacheVersion(SW.precache({ root: APP }), "1.58.0"), withVersion);
t.ok("a different build label changes it", SW.cacheVersion(list, "1.59.0") !== withVersion);

put(APP, "docs/extra.js", "window.extra = 1;\n");
var afterAdd = SW.cacheVersion(SW.precache({ root: APP }), "1.58.0");
t.ok("a file added to the tree changes it", afterAdd !== withVersion);
try { fs.unlinkSync(path.join(APP, "docs/extra.js")); } catch (e) { }
t.eq("and removing it again gives the first one back", SW.cacheVersion(SW.precache({ root: APP }), "1.58.0"), withVersion);

/* ---------- generate: a worker that parses and behaves ---------- */

var source = SW.generate({ root: APP, name: "cobble", assetVersion: "1.58.0" });
t.ok("the worker names its cache from the list", source.indexOf('const CACHE_VERSION = "cobble-' + withVersion + '"') !== -1, source.slice(0, 400));
t.ok("the worker keeps the build label", /const ASSET_VERSION = "1\.58\.0"/.test(source));
t.ok("the worker lists the shell", /const PRECACHE = \[/.test(source) && source.indexOf('"./docs/index.html"') !== -1);
t.ok("the worker lists the optional files", /const OPTIONAL = \[\n {2}"\.\/screenshots\/big\.png"/.test(source));
t.ok("install fetches with cache:reload", /cache: "reload"/.test(source));
t.ok("a missing file does not abort the install", /One missing file must never abort the install/.test(source));
t.ok("activate deletes the other caches", /key !== CACHE_NAME/.test(source) && /caches\.delete\(key\)/.test(source));
t.ok("activate claims the clients", /clients\.claim\(\)/.test(source));
t.ok("fetch handles GET and the same origin only", /request\.method !== "GET"/.test(source) && /url\.origin !== self\.location\.origin/.test(source));
t.ok("a navigation is network first", /request\.mode === "navigate"/.test(source) && /const fresh = await fetch\(request\)/.test(source));
t.ok("and falls back to the shell", /cache\.match\("\.\/index\.html"\)/.test(source));

/* It parses, and it runs: the handlers register and a fetch is answered from the cache. */
var handlers = {};
var put_ = [];
var sandbox = {
  self: {
    addEventListener: function (name, fn) { handlers[name] = fn; },
    skipWaiting: function () { return Promise.resolve(); },
    clients: { claim: function () { return Promise.resolve(); } },
    location: { origin: "https://example.test" }
  },
  caches: {
    open: function () { return Promise.resolve({ put: function (u, r) { put_.push(u); return Promise.resolve(); }, match: function () { return Promise.resolve({ cached: true }); } }); },
    keys: function () { return Promise.resolve(["old-cache", "new"]); },
    "delete": function () { return Promise.resolve(true); }
  },
  fetch: function () { return Promise.resolve({ ok: true, clone: function () { return this; } }); },
  Request: function (url) { this.url = url; },
  Response: function (body, init) { this.body = body; this.status = (init || {}).status; },
  URL: URL,
  Promise: Promise
};
sandbox.self.caches = sandbox.caches;
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
t.ok("the worker registers install, activate and fetch", !!(handlers.install && handlers.activate && handlers.fetch));

var ignored = false;
handlers.fetch({
  request: { method: "POST", url: "https://example.test/x", mode: "no-cors" },
  respondWith: function () { ignored = true; }
});
t.ok("a POST is left alone", ignored === false);

/* ---------- write and check ---------- */

var written = SW.write({ root: APP, name: "cobble", assetVersion: "1.58.0" });
t.eq("write() writes the worker and the offline page", written.length, 2);
t.ok("both files are on disk", fs.existsSync(path.join(APP, "sw.js")) && fs.existsSync(path.join(APP, "404.html")));

var clean = SW.check({ root: APP, name: "cobble" });
t.ok("check() passes on the worker it just wrote", clean.ok, JSON.stringify(clean));
t.eq("check() counts what it cached", clean.required, list.required.length);

put(APP, "docs/late.js", "window.late = 1;\n");
var behind = SW.check({ root: APP });
t.ok("check() catches a file the worker does not cache", !behind.ok && behind.missing.indexOf("./docs/late.js") !== -1, JSON.stringify(behind));
t.ok("check() says which way it is wrong", /does not cache/.test(behind.reason), behind.reason);

SW.write({ root: APP, name: "cobble", assetVersion: "1.58.0" });
t.ok("regenerating fixes it", SW.check({ root: APP }).ok);

try { fs.unlinkSync(path.join(APP, "docs/late.js")); } catch (e) { }
var ahead = SW.check({ root: APP });
t.ok("check() catches an entry with no file behind it", !ahead.ok && ahead.extra.indexOf("./docs/late.js") !== -1, JSON.stringify(ahead));

SW.write({ root: APP, name: "cobble", assetVersion: "1.58.0" });
var tampered = fs.readFileSync(path.join(APP, "sw.js"), "utf8").replace(/const CACHE_VERSION = "[^"]*"/, 'const CACHE_VERSION = "v00000000"');
fs.writeFileSync(path.join(APP, "sw.js"), tampered);
var stale = SW.check({ root: APP });
t.ok("check() catches a stale cache name", !stale.ok && stale.stale.length === 1, JSON.stringify(stale.stale));
t.ok("check() reports the name it wanted", stale.stale[0].want === withVersion, JSON.stringify(stale.stale));

var absent = SW.check({ root: path.join(TMP, "nothing") });
t.ok("check() fails a repo with no worker", !absent.ok && /^no sw\.js$/.test(absent.reason));

/* ---------- the offline page and the snippet ---------- */

var page = SW.offlinePage({ title: "Offline", message: "Nothing here yet." });
t.ok("the offline page is a whole document", /^<!doctype html>/.test(page) && /<\/html>\s*$/.test(page));
t.ok("it needs nothing from the network", (page.match(/https?:\/\//g) || []).length === 0);
t.ok("it has no script", page.indexOf("<script") === -1);
t.ok("it carries the message", page.indexOf("Nothing here yet.") !== -1);
t.ok("it escapes the title", SW.offlinePage({ title: 'a "b" <c>' }).indexOf("a &quot;b&quot; &lt;c&gt;") !== -1);

var snippet = SW.registerSnippet({ path: "./sw.js" });
t.ok("the snippet registers the worker", /serviceWorker\.register\("\.\/sw\.js"\)/.test(snippet), snippet);
t.ok("the snippet skips file://", /location\.protocol !== "file:"/.test(snippet));

/* ---------- the module's own shape ---------- */

t.eq("version is 1.0.0", SW.version, "1.0.0");
["precache", "cacheVersion", "generate", "write", "check", "offlinePage", "registerSnippet"].forEach(function (fn) {
  t.ok("exports " + fn + "()", typeof SW[fn] === "function");
});

/* ---------- the worker, run: install fills the cache, a fetch is answered ---------- */

var answered = null, ignored = false, waited = null;
handlers.install({ waitUntil: function (p) { waited = p; } });
handlers.fetch({
  request: { method: "GET", url: "https://example.test/docs/app.js", mode: "no-cors" },
  respondWith: function (p) { answered = p; }
});
handlers.fetch({
  request: { method: "POST", url: "https://example.test/x", mode: "no-cors" },
  respondWith: function () { ignored = true; }
});

Promise.resolve(waited).then(function () {
  t.ok("install precaches every file it lists", put_.length === list.required.length + list.optional.length,
    put_.length + " of " + (list.required.length + list.optional.length));
  /* a worker written before this kit: its own array name, single quotes, ./ paths */
  var legacy = path.join(TMP, "legacy");
  put(legacy, "index.html", "<html></html>");
  put(legacy, "app.js", "// app");
  put(legacy, "sw.js", ["'use strict';", "const VERSION = 'app-v1';",
    "const APP = ['./', 'index.html', 'app.js'];", "self.addEventListener('install', function () {});"].join("\n"));
  var lg = SW.check({ root: legacy, list: "APP", optionalList: "none", versionConst: "VERSION", checkVersion: false });
  t.ok("a worker with its own array name is read, not refused", lg.reason !== "no APP array to read", lg.reason);
  t.ok("single quotes are read, so nothing in the tree reads as uncached", lg.missing.length === 0, JSON.stringify(lg.missing));
  t.ok("'./app.js' and 'app.js' are the same path", lg.missing.indexOf("./app.js") === -1, JSON.stringify(lg.missing));

  return Promise.resolve(answered);

}).then(function () {
  t.ok("a cached asset is answered from the cache", answered !== null);
  t.ok("a POST is left alone", ignored === false);
}).catch(function (e) {
  t.ok("the worker ran without throwing", false, String(e && e.message));

  /* a worker written before this kit: its own array name, single quotes, ./ paths */
  var legacy = path.join(TMP, "legacy");
  put(legacy, "index.html", "<html></html>");
  put(legacy, "app.js", "// app");
  put(legacy, "sw.js", ["'use strict';", "const VERSION = 'app-v1';",
    "const APP = ['./', 'index.html', 'app.js'];", "self.addEventListener('install', function () {});"].join("\n"));
  var lg = SW.check({ root: legacy, list: "APP", optionalList: "none", versionConst: "VERSION", checkVersion: false });
  t.ok("a worker with its own array name is read, not refused", lg.reason !== "no APP array to read", lg.reason);
  t.ok("single quotes are read, so nothing in the tree reads as uncached", lg.missing.length === 0, JSON.stringify(lg.missing));
  t.ok("'./app.js' and 'app.js' are the same path", lg.missing.indexOf("./app.js") === -1, JSON.stringify(lg.missing));
}).then(function () {
  rm(TMP);
  process.exit(t.done());
});
