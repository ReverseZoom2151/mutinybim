/**
 * The page script that measures scroll areas for the coverage report (#3523). It only reads: it
 * neither scrolls, clicks nor changes the page.
 *
 * It is a plain string, run with the DevTools protocol's `Runtime.evaluate`, so no build step can
 * add helpers that do not exist in the page. It returns `ScrollArea[]` (see `coverage.ts`), each
 * tagged with the key of the top-level region it sits in, worked out the way `regionsOf` does from
 * the accessibility tree (see `startsRegion`).
 */

/** The function source. Call it as `(${SCAN_SCROLL_AREAS})()`. */
export const SCAN_SCROLL_AREAS = String.raw`function () {
  var OVERLAYS = { dialog: 1, alertdialog: 1, menu: 1, tooltip: 1 };
  var LANDMARKS = { banner: 1, navigation: 1, main: 1, complementary: 1, contentinfo: 1, search: 1, toolbar: 1, menubar: 1, region: 1, form: 1 };
  var ROWS = { row: 1, listitem: 1, option: 1, treeitem: 1, gridcell: 0 };
  function nameOf(el) {
    var label = el.getAttribute("aria-label");
    if (label && label.trim()) return label.trim();
    var ids = (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
    var parts = [];
    for (var i = 0; i < ids.length; i++) {
      var ref = document.getElementById(ids[i]);
      if (ref && ref.textContent) parts.push(ref.textContent.trim());
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }
  function roleOf(el) {
    var explicit = (el.getAttribute("role") || "").trim().split(/\s+/)[0];
    if (explicit) return explicit.toLowerCase();
    var tag = el.tagName.toLowerCase();
    if (tag === "dialog") return "dialog";
    if (tag === "nav") return "navigation";
    if (tag === "main") return "main";
    if (tag === "aside") return "complementary";
    if (tag === "header" && !el.closest("article, aside, main, nav, section")) return "banner";
    if (tag === "footer" && !el.closest("article, aside, main, nav, section")) return "contentinfo";
    if (tag === "section" && nameOf(el)) return "region";
    if (tag === "form" && nameOf(el)) return "form";
    if (tag === "ul" || tag === "ol") return "list";
    if (tag === "table") return "table";
    return "";
  }
  function key(el) {
    var role = roleOf(el), name = nameOf(el);
    return name ? role + ' "' + name + '"' : role;
  }
  var PAGE_LEVEL = { banner: 1, main: 1, contentinfo: 1 };
  function regionOf(el) {
    var chain = [];
    for (var up = el; up && up.nodeType === 1; up = up.parentElement) chain.unshift(up);
    var region = null, holder = null;
    for (var c = 0; c < chain.length; c++) {
      var role = roleOf(chain[c]), name = nameOf(chain[c]);
      var starts = OVERLAYS[role] ? true
        : !LANDMARKS[role] || ((role === "region" || role === "form") && !name) ? false
        : holder === null ? true
        : !!(PAGE_LEVEL[holder] && !PAGE_LEVEL[role] && name);
      if (starts) { region = key(chain[c]); holder = role; }
    }
    return region === null ? "page outside any region" : region;
  }
  function isRow(el) {
    var role = roleOf(el) || "";
    var tag = el.tagName.toLowerCase();
    return ROWS[role] === 1 || (!el.getAttribute("role") && (tag === "li" || tag === "tr"));
  }
  function count(el, attr) {
    var value = Number(el.getAttribute(attr));
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
  }
  var out = [];
  var all = document.querySelectorAll("*");
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    if (el.clientHeight <= 0) continue;
    var style = getComputedStyle(el);
    var page = el === document.scrollingElement;
    var down = el.scrollHeight > el.clientHeight + 1 && (page || style.overflowY === "auto" || style.overflowY === "scroll");
    var across = el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && (page || style.overflowX === "auto" || style.overflowX === "scroll");
    if (!down && !across) continue;
    var box = el.getBoundingClientRect();
    var rows = [];
    var inner = el.querySelectorAll("*");
    for (var j = 0; j < inner.length && rows.length < 5000; j++) if (isRow(inner[j])) rows.push(inner[j]);
    var seen = 0;
    for (var k = 0; k < rows.length; k++) {
      var r = rows[k].getBoundingClientRect();
      if (r.height > 0 && r.bottom > box.top && r.top < box.bottom) seen++;
    }
    var declared = count(el, "aria-rowcount");
    if (declared === undefined) {
      var first = el.querySelector("[aria-setsize]");
      if (first) declared = count(first, "aria-setsize");
    }
    var total = declared !== undefined ? declared : rows.length;
    var role = page ? "page" : (roleOf(el) || el.tagName.toLowerCase());
    var name = nameOf(el);
    var area = {
      region: page ? "page outside any region" : regionOf(el),
      label: name ? role + ' "' + name + '"' : el.getAttribute("data-testid") ? role + ' [data-testid="' + el.getAttribute("data-testid") + '"]' : role,
      scrollHeight: Math.round(el.scrollHeight),
      clientHeight: Math.round(el.clientHeight)
    };
    if (!down) area.scrollHeight = area.clientHeight;
    if (across) { area.scrollWidth = Math.round(el.scrollWidth); area.clientWidth = Math.round(el.clientWidth); }
    if (down && total > 0) { area.rows = total; area.rowsSeen = Math.min(seen, total); }
    out.push(area);
  }
  return out;
}`;
