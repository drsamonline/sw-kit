/* test-kit — the four tests a single-file app needs, in one zero-dependency file.
 * PolyForm Noncommercial 1.0.0. (c) 2026 Dr Sohil Momin.
 *
 *   smoke()      every local src/href resolves to a file, nothing loads off-origin
 *   render()     the page actually draws something (headless Chromium + a PNG decode)
 *   failedSave() a save that threw says so, instead of reporting success
 *   create()     the runner those three report into, for the app's own suite
 *
 * The three page tests exist because of four incidents, each of which passed every
 * other check: a scaffold shipped with its kits in the wrong folder and the page
 * 404'd its own runtime; a landing page shipped blank and the links still resolved;
 * a save handler called persist() and then set "ok" unconditionally, so a throwing
 * localStorage told the person their work was kept.
 *
 * Node-only (it reads the filesystem and shells out to a browser). The runner half
 * also works in a browser, where nothing else is loaded.
 */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TestKit = factory();
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var VERSION = "1.0.0";

  function nodeRequire(name) {
    if (typeof require !== "function") throw new Error("test-kit: " + name + " needs Node");
    return require(name);
  }

  /* ---------------- runner ---------------- */

  function create(opts) {
    opts = opts || {};
    var log = opts.log || function (line) { console.log(line); };
    var quiet = !!opts.quiet;
    var name = opts.name || "tests";
    var pass = 0, fail = 0, failures = [];

    function record(okay, label, detail) {
      if (okay) {
        pass++;
        if (!quiet) log("PASS  " + label + (detail ? "  (" + detail + ")" : ""));
      } else {
        fail++;
        failures.push({ name: label, detail: detail || "" });
        if (!quiet) log("FAIL  " + label + (detail ? "  (" + detail + ")" : ""));
      }
    }

    function show(v) {
      try { return JSON.stringify(v); } catch (e) { return String(v); }
    }

    return {
      name: name,
      ok: function (label, cond, detail) {
        record(!!cond, label, detail === undefined ? "" : String(detail));
        return !!cond;
      },
      eq: function (label, actual, expected) {
        var okay = show(actual) === show(expected);
        record(okay, label, okay ? "" : "got " + show(actual) + ", want " + show(expected));
        return okay;
      },
      near: function (label, actual, expected, epsilon) {
        var okay = Math.abs(actual - expected) <= (epsilon === undefined ? 1e-9 : epsilon);
        record(okay, label, okay ? "" : "got " + actual + ", want " + expected);
        return okay;
      },
      throws: function (label, fn, match) {
        try {
          fn();
        } catch (e) {
          if (match && String(e && e.message).indexOf(match) === -1) {
            record(false, label, 'threw "' + (e && e.message) + '", wanted "' + match + '"');
            return false;
          }
          record(true, label);
          return e;
        }
        record(false, label, "did not throw");
        return false;
      },
      summary: function () {
        return { name: name, pass: pass, fail: fail, failures: failures.slice() };
      },
      /* Print the count line and return the process exit code: 0 or 1. */
      done: function () {
        log("\n" + pass + " passed, " + fail + " failed");
        return fail ? 1 : 0;
      }
    };
  }

  /* ---------------- smoke: do the references resolve? ---------------- */

  var OFF_ORIGIN = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
  var SKIP_SCHEME = /^(?:https?:|mailto:|tel:|data:|javascript:|blob:|about:)/i;

  function refs(html) {
    var out = [], re = /(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, m;
    while ((m = re.exec(html))) out.push({ attr: /src/i.test(m[0].slice(0, 4)) ? "src" : "href", ref: m[1] !== undefined ? m[1] : m[2] });
    return out;
  }

  function smoke(opts) {
    opts = opts || {};
    var fs = nodeRequire("fs"), path = nodeRequire("path");
    var root = path.resolve(opts.root || ".");
    var pages = opts.pages || ["docs/index.html"];
    var failures = [], checked = 0;

    pages.forEach(function (rel) {
      var abs = path.resolve(root, rel);
      if (!fs.existsSync(abs)) { failures.push({ page: rel, ref: "", reason: "missing page" }); return; }
      var html = fs.readFileSync(abs, "utf8");
      refs(html).forEach(function (item) {
        var ref = item.ref.trim();
        if (!ref || ref.charAt(0) === "#") return;
        if (SKIP_SCHEME.test(ref)) {
          /* A link out to the source repository is fine. A *resource* loaded from
           * another origin is not: the app must work with no network at all. */
          if (item.attr === "src" && !/^(?:data:|blob:)/i.test(ref)) {
            failures.push({ page: rel, ref: ref, reason: "loads a resource off-origin" });
          }
          return;
        }
        if (OFF_ORIGIN.test(ref)) {
          if (item.attr === "src") failures.push({ page: rel, ref: ref, reason: "protocol-relative src" });
          return;
        }
        var clean = ref.split("#")[0].split("?")[0];
        if (!clean) return;
        checked++;
        var target = path.resolve(path.dirname(abs), clean);
        var found = false;
        try { found = fs.existsSync(target) && (fs.statSync(target).isFile() || fs.statSync(path.join(target, "index.html")).isFile()); } catch (e) { found = false; }
        if (!found) failures.push({ page: rel, ref: ref, reason: "does not resolve to a file" });
      });
    });

    return { ok: failures.length === 0, checked: checked, pages: pages.length, failures: failures };
  }

  /* ---------------- render: does the page draw? ---------------- */

  function paeth(a, b, c) {
    var p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
  }

  /* A minimal PNG decoder: 8-bit, non-interlaced, greyscale / RGB / RGBA.
   * Enough to answer "is this screenshot one flat colour", and nothing more. */
  function decodePng(buf) {
    var zlib = nodeRequire("zlib");
    if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
    var pos = 8, width = 0, height = 0, bitDepth = 0, colourType = 0, idat = [];
    while (pos + 8 <= buf.length) {
      var len = buf.readUInt32BE(pos), type = buf.toString("ascii", pos + 4, pos + 8);
      var data = buf.slice(pos + 8, pos + 8 + len);
      if (type === "IHDR") {
        width = data.readUInt32BE(0); height = data.readUInt32BE(4);
        bitDepth = data[8]; colourType = data[9];
        if (data[12] !== 0) throw new Error("interlaced PNG not supported");
      } else if (type === "IDAT") idat.push(data);
      else if (type === "IEND") break;
      pos += 12 + len;
    }
    if (bitDepth !== 8) throw new Error("unsupported bit depth " + bitDepth);
    var channels = colourType === 6 ? 4 : colourType === 2 ? 3 : colourType === 0 ? 1 : colourType === 4 ? 2 : 0;
    if (!channels) throw new Error("unsupported colour type " + colourType);
    var raw = zlib.inflateSync(Buffer.concat(idat));
    var stride = width * channels, out = Buffer.alloc(width * height * channels), prev = Buffer.alloc(stride);
    for (var y = 0; y < height; y++) {
      var filter = raw[y * (stride + 1)];
      var cur = Buffer.from(raw.slice(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride));
      for (var x = 0; x < stride; x++) {
        var a = x >= channels ? cur[x - channels] : 0, b = prev[x], c = x >= channels ? prev[x - channels] : 0;
        if (filter === 1) cur[x] = (cur[x] + a) & 255;
        else if (filter === 2) cur[x] = (cur[x] + b) & 255;
        else if (filter === 3) cur[x] = (cur[x] + ((a + b) >> 1)) & 255;
        else if (filter === 4) cur[x] = (cur[x] + paeth(a, b, c)) & 255;
        else if (filter !== 0) throw new Error("bad PNG filter " + filter);
      }
      cur.copy(out, y * stride);
      prev = cur;
    }
    return { width: width, height: height, channels: channels, data: out };
  }

  /* How many distinct colours, and how much of the image is not the modal colour. */
  function imageStats(png, step) {
    step = Math.max(1, step || 1);
    var seen = Object.create(null), counts = Object.create(null), total = 0;
    var ch = png.channels, data = png.data;
    for (var y = 0; y < png.height; y += step) {
      for (var x = 0; x < png.width; x += step) {
        var i = (y * png.width + x) * ch;
        var key = ch >= 3 ? (data[i] << 16 | data[i + 1] << 8 | data[i + 2]) : data[i];
        seen[key] = true;
        counts[key] = (counts[key] || 0) + 1;
        total++;
      }
    }
    var modal = 0, k;
    for (k in counts) if (counts[k] > modal) modal = counts[k];
    return { colours: Object.keys(seen).length, pixels: total, ink: total ? 1 - modal / total : 0 };
  }

  function render(opts) {
    opts = opts || {};
    var fs = nodeRequire("fs"), path = nodeRequire("path"), os = nodeRequire("os"), cp = nodeRequire("child_process");
    var root = path.resolve(opts.root || ".");
    var page = path.resolve(root, opts.page || "docs/index.html");
    if (!fs.existsSync(page)) return { ok: false, colours: 0, ink: 0, reason: "no " + (opts.page || "docs/index.html") };
    var out = path.join(os.tmpdir(), "render-" + process.pid + "-" + Date.now() + ".png");
    var candidates = opts.chromium ? [opts.chromium]
      : [process.env.CHROME_BIN, "chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "chrome"].filter(Boolean);
    var args = ["--headless", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
      "--window-size=" + (opts.width || 1440) + "," + (opts.height || 1000),
      "--screenshot=" + out, "file://" + page];
    var lastError = "";
    var ran = false;
    for (var c = 0; c < candidates.length && !ran; c++) {
      try {
        cp.execFileSync(candidates[c], args, { stdio: "ignore", timeout: opts.timeout || 60000 });
        ran = true;
      } catch (e) {
        lastError = candidates[c] + ": " + (e && e.message);
      }
    }
    if (!ran) return { ok: false, colours: 0, ink: 0, reason: "could not run a browser (" + lastError + ")" };
    if (!fs.existsSync(out)) return { ok: false, colours: 0, ink: 0, reason: "no screenshot produced" };
    var stats;
    try { stats = imageStats(decodePng(fs.readFileSync(out)), opts.step || 2); }
    finally { try { fs.unlinkSync(out); } catch (e) { /* temp file */ } }
    var minColours = opts.minColours === undefined ? 8 : opts.minColours;
    var minInk = opts.minInk === undefined ? 0.01 : opts.minInk;
    var ok = stats.colours >= minColours && stats.ink >= minInk;
    return {
      ok: ok, colours: stats.colours, ink: Math.round(stats.ink * 10000) / 10000, pixels: stats.pixels,
      reason: ok ? "" : "a blank page: " + stats.colours + " colours, ink " + Math.round(stats.ink * 1000) / 1000
    };
  }

  /* ---------------- failedSave: does a save that failed say so? ---------------- */

  var FAIL_WORDS = ["not saved", "not-saved", "could not", "couldn't", "cannot save", "can't save",
    "failed", "failure", "unable to save", "error", "storage full", "quota"];
  var SUCCESS_WORDS = ["saved", "saved!", "done", "ok", "success", "added", "updated", "imported"];

  function containsAny(text, words) {
    var low = String(text || "").toLowerCase();
    for (var i = 0; i < words.length; i++) if (low.indexOf(String(words[i]).toLowerCase()) !== -1) return words[i];
    return "";
  }

  /* The rule, in one function so it can be tested without a DOM: after a write that
   * threw, the page must show a failure word, and must not be left with only a
   * cheerful one. */
  function verdict(text, opts) {
    opts = opts || {};
    var fail = containsAny(text, opts.failWords || FAIL_WORDS);
    var success = containsAny(text, opts.successWords || SUCCESS_WORDS);
    if (fail) return { ok: true, word: fail, success: success };
    return { ok: false, word: "", success: success, reason: success ? 'reports success ("' + success + '") after a failed write' : "no failure message shown" };
  }

  function buildWindow(JSDOM, html, url, scripts, throws) {
    var dom = new JSDOM(html, { url: url, runScripts: "outside-only", pretendToBeVisual: true });
    var w = dom.window;
    var store = Object.create(null), writes = 0;
    var fake = {
      getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
      setItem: function (k, v) { writes++; if (throws) { var e = new Error("QuotaExceededError"); e.name = "QuotaExceededError"; throw e; } store[k] = String(v); },
      removeItem: function (k) { delete store[k]; },
      clear: function () { store = Object.create(null); },
      key: function (i) { return Object.keys(store)[i] || null; }
    };
    Object.defineProperty(fake, "length", { get: function () { return Object.keys(store).length; } });
    Object.defineProperty(w, "localStorage", { configurable: true, get: function () { return fake; } });

    w.URL.createObjectURL = function () { return "blob:x"; };
    w.URL.revokeObjectURL = function () { };
    w.HTMLAnchorElement.prototype.click = function () { };
    w.prompt = function () { return "x"; };
    w.confirm = function () { return true; };
    w.alert = function () { };
    w.matchMedia = w.matchMedia || function () { return { matches: false, addListener: function () { }, removeListener: function () { }, addEventListener: function () { }, removeEventListener: function () { } }; };
    var ctx = {};
    ["clearRect", "beginPath", "moveTo", "lineTo", "stroke", "fillRect", "fill", "arc", "closePath",
      "save", "restore", "translate", "rotate", "scale", "quadraticCurveTo", "bezierCurveTo", "ellipse",
      "rect", "setTransform", "drawImage", "putImageData", "strokeRect", "clip", "measureText",
      "createLinearGradient", "createRadialGradient", "createPattern", "getImageData", "createImageData", "setLineDash"]
      .forEach(function (fn) {
        ctx[fn] = function () {
          if (fn === "measureText") return { width: 10 };
          if (fn === "createLinearGradient" || fn === "createRadialGradient") return { addColorStop: function () { } };
          if (fn === "getImageData") return { data: [] };
          if (fn === "createImageData") return { data: [] };
          if (fn === "createPattern") return {};
          return undefined;
        };
      });
    w.HTMLCanvasElement.prototype.getContext = function () { return ctx; };
    w.HTMLCanvasElement.prototype.toDataURL = function () { return "data:image/png;base64,"; };
    w.HTMLCanvasElement.prototype.getBoundingClientRect = function () { return { left: 0, top: 0, width: 900, height: 420, right: 900, bottom: 420 }; };

    var errors = [];
    scripts.forEach(function (src) {
      try { w.eval(src); } catch (e) { errors.push(String(e && e.message)); }
    });
    return { dom: dom, w: w, writes: function () { return writes; }, errors: errors };
  }

  function localScripts(html, pageDir) {
    var fs = nodeRequire("fs"), path = nodeRequire("path");
    var out = [], re = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/gi, m;
    while ((m = re.exec(html))) {
      var src = m[1] !== undefined ? m[1] : m[2];
      if (SKIP_SCHEME.test(src) || OFF_ORIGIN.test(src)) continue;
      var abs = path.resolve(pageDir, src.split("?")[0].split("#")[0]);
      try { if (fs.existsSync(abs)) out.push(fs.readFileSync(abs, "utf8")); } catch (e) { /* unreadable */ }
    }
    return out;
  }

  function buttons(w) {
    var list = [];
    try {
      var found = w.document.querySelectorAll("button, [role=button], input[type=submit], input[type=button]");
      for (var i = 0; i < found.length; i++) list.push(found[i]);
    } catch (e) { /* no document */ }
    return list;
  }

  function failedSave(opts) {
    opts = opts || {};
    var fs = nodeRequire("fs"), path = nodeRequire("path");
    var JSDOM = opts.JSDOM;
    if (!JSDOM) { try { JSDOM = nodeRequire("jsdom").JSDOM; } catch (e) { return { ok: false, checked: 0, failures: [], reason: "jsdom is not installed (pass opts.JSDOM)" }; } }
    var root = path.resolve(opts.root || ".");
    var rel = opts.page || "docs/play/index.html";
    var abs = path.resolve(root, rel);
    if (!fs.existsSync(abs)) return { ok: false, checked: 0, failures: [], reason: "no " + rel };
    var html = fs.readFileSync(abs, "utf8");
    var scripts = localScripts(html, path.dirname(abs));
    var url = "https://example.test/" + rel.split(path.sep).join("/");
    var maxButtons = opts.maxButtons || 200;

    /* Pass 1 — with working storage, find the buttons that actually write. */
    var first = buildWindow(JSDOM, html, url, scripts, false);
    var saving = [], list = buttons(first.w).slice(0, maxButtons);
    list.forEach(function (btn, i) {
      var before = first.writes();
      try { btn.click(); } catch (e) { /* a handler that throws is its own bug */ }
      if (first.writes() > before) saving.push(i);
    });

    if (!saving.length) {
      return { ok: true, checked: 0, saving: 0, failures: [], reason: "no button wrote to storage, so there is nothing to fail", errors: first.errors };
    }

    /* Pass 2 — the same buttons, with a setItem that throws. */
    var second = buildWindow(JSDOM, html, url, scripts, true);
    var secondButtons = buttons(second.w).slice(0, maxButtons);
    var failures = [], checked = 0;
    saving.forEach(function (i) {
      var btn = secondButtons[i];
      if (!btn) return;
      try { btn.click(); } catch (e) { /* the app's own throw */ }
      checked++;
      var text = (second.w.document.body && second.w.document.body.textContent) || "";
      var v = verdict(text, opts);
      if (!v.ok) failures.push({ button: i, label: (btn.textContent || "").trim().slice(0, 40), reason: v.reason });
    });

    return { ok: failures.length === 0, checked: checked, saving: saving.length, failures: failures, errors: second.errors };
  }

  return {
    version: VERSION,
    create: create,
    smoke: smoke,
    render: render,
    failedSave: failedSave,
    verdict: verdict,
    refs: refs,
    png: { decode: decodePng, stats: imageStats },
    FAIL_WORDS: FAIL_WORDS.slice(),
    SUCCESS_WORDS: SUCCESS_WORDS.slice()
  };
}));
