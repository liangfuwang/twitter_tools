// Adds "export as image" / "export as Markdown" items to the share menu of a post.
// Runs after content.js (shares its ttSettings global) and html-to-image (lib/html-to-image.js).

const TT_EXPORT_ITEMS = [
  {
    key: "exportImage",
    label: "导出为图片",
    icon: "M5.5 3h13C19.88 3 21 4.12 21 5.5v13c0 1.38-1.12 2.5-2.5 2.5h-13C4.12 21 3 19.88 3 18.5v-13C3 4.12 4.12 3 5.5 3zm0 2c-.28 0-.5.22-.5.5v13c0 .28.22.5.5.5h13c.28 0 .5-.22.5-.5v-13c0-.28-.22-.5-.5-.5h-13zM9.5 7.5a1.75 1.75 0 110 3.5 1.75 1.75 0 010-3.5zM6 17l3.5-4.5 2.5 3 2-2.5L18 17H6z",
    run: ttExportImage,
  },
  {
    key: "exportMd",
    label: "导出为 Markdown",
    icon: "M6.5 2h8L20 7.5v13c0 .83-.67 1.5-1.5 1.5h-12C5.67 22 5 21.33 5 20.5v-17C5 2.67 5.67 2 6.5 2zm0 2c-.28 0-.5.22-.5.5v16c0 .28.22.5.5.5h12c.28 0 .5-.22.5-.5V8h-4.5V4h-8zM8 12h8v2H8v-2zm0 4h8v2H8v-2z",
    run: ttExportMarkdown,
  },
];

let ttShareButton = null;

// The share button is the only menu button in the action bar that is not the "..." caret.
document.addEventListener(
  "click",
  (e) => {
    const btn = e.target.closest?.('article button[aria-haspopup="menu"], article button[data-engagement-action="share"]');
    if (!btn) return;
    const action = btn.closest("[data-engagement-action]")?.dataset?.engagementAction;
    const legacyShare = btn.closest('[role="group"]') &&
      !btn.closest('[data-testid="retweet"], [data-testid="unretweet"], [data-testid="caret"]');
    ttShareButton = (action ? action === "share" : legacyShare) ? btn : null;
    // Some versions mount the popup on pointer-down, before this click is delivered.
    if (action === "share") requestAnimationFrame(() => {
      if (ttAlive() && ttShareButton === btn) ttInjectExport();
    });
  },
  true
);

function ttToast(text) {
  const el = document.createElement("div");
  el.textContent = text;
  el.style.cssText =
    "position:fixed;left:50%;bottom:48px;transform:translateX(-50%);z-index:99999;padding:10px 16px;border-radius:8px;background:#1d9bf0;color:#fff;font:15px sans-serif;";
  document.body.append(el);
  setTimeout(() => el.remove(), 2500);
}

function ttDownload(href, filename) {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
}

function ttStatusInfo(article) {
  return ttPostStatus(article) || { handle: "tweet", id: String(Date.now()), url: location.href };
}

// Drawing cross-origin video frames (or page-owned canvases) taints the export canvas.
// Keep a static cover and an explicit link instead of asking html-to-image to read their pixels.
function ttStaticMedia(copy, url) {
  for (const media of copy.querySelectorAll('[data-testid="videoPlayer"], video, canvas, iframe')) {
    if (!copy.contains(media)) continue;
    const video = media.tagName === "VIDEO" ? media : media.querySelector("video");
    const poster = video?.poster || video?.getAttribute("poster");
    const card = document.createElement("div");
    card.style.cssText = "display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:80px;padding:12px;box-sizing:border-box;border:1px solid #aab8c2;border-radius:12px;overflow:hidden;font:14px sans-serif;";
    if (poster && /^(https?:|data:image\/)/i.test(poster)) {
      const image = document.createElement("img");
      image.src = poster;
      image.alt = "视频封面";
      image.style.cssText = "display:block;width:100%;aspect-ratio:16/9;max-height:480px;object-fit:contain;";
      card.append(image);
    }
    const link = document.createElement("a");
    link.href = url;
    link.textContent = video ? "视频（请查看原帖）" : "动态内容（请查看原帖）";
    card.append(link);
    media.replaceWith(card);
  }
}

// Notes are local aliases. Restore the author's text on a detached copy for both exports.
function ttExportCopy(article) {
  const copy = article.cloneNode(true);
  copy.setAttribute("data-tt-export-copy", "");
  for (const pill of copy.querySelectorAll(".tt-note-pill")) pill.remove();
  for (const link of copy.querySelectorAll("a[data-tt-orig]")) {
    link.textContent = link.dataset.ttOrig;
    link.removeAttribute("data-tt-orig");
  }
  return copy;
}

// X renders some parts in ways that do not survive html-to-image (rolling view-count digits, header buttons), so the
// image is taken from an off-screen copy of the post with those parts removed or flattened.
function ttCleanCopy(article) {
  const copy = ttExportCopy(article);
  const bar = copy.querySelector('[data-testid="reply"]')?.closest('[role="group"]') ||
    copy.querySelector('[data-engagement-action="reply"]')?.parentElement;
  for (const el of copy.querySelectorAll('button[data-slot="xds-menu-trigger"], .tt-ui-follow, .tt-ui-menu')) el.remove();
  let parent = bar?.parentElement;
  bar?.remove();
  while (parent && parent !== copy && !parent.firstElementChild) {
    const next = parent.parentElement;
    parent.remove();
    parent = next;
  }
  // The timestamp row (time · views) is shrink-wrapped to widths measured with X's own font and its view-count
  // digits roll in separate clipped boxes, so flatten it into plain text that cannot wrap.
  const views = copy.querySelector('a[href$="/analytics"]');
  const source = article.querySelector('a[href$="/analytics"]');
  const row = views?.parentElement;
  if (row && source && !views.hasAttribute("data-base-ui-tooltip-trigger")) {
    const style = getComputedStyle(source.parentElement.firstElementChild);
    const part = (text, bold) => {
      const span = document.createElement("span");
      span.textContent = text;
      span.style.cssText = "white-space:nowrap;font-weight:" + (bold ? 700 : 400);
      return span;
    };
    const line = document.createElement("div");
    line.style.cssText = "white-space:nowrap;width:max-content;font-size:" + style.fontSize + ";line-height:" + style.lineHeight + ";color:" + style.color;
    line.append(part(row.firstElementChild.textContent + " · "), part(source.textContent, true));
    row.replaceChildren(line);
  }
  // "相关 / 查看引用" row under the timestamp (detail page only): not part of the post.
  const quotes = copy.querySelector('a[href$="/quotes"]');
  const related = quotes && Array.from(copy.querySelectorAll("button")).findLast((b) => b.compareDocumentPosition(quotes) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (quotes && related) {
    let row = quotes;
    while (row.parentElement && !row.contains(related)) row = row.parentElement;
    if (!row.querySelector(TT_POST_TEXT) && row !== copy) row.remove();
  }
  // Names and handles are ellipsised to widths measured with X's own font; let them run to full length.
  for (const el of copy.querySelectorAll('[data-testid="User-Name"], [data-testid="User-Name"] *')) {
    el.style.overflow = "visible";
    el.style.textOverflow = "clip";
    el.style.maxWidth = "none";
    el.style.flexShrink = "0";
    el.style.whiteSpace = "nowrap";
  }
  ttStaticMedia(copy, ttStatusInfo(article).url);
  copy.style.borderBottom = "none";
  return copy;
}

async function ttExportImage(article) {
  const info = ttStatusInfo(article);
  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;top:0;left:-100000px;width:" + article.getBoundingClientRect().width + "px;";
  try {
    const copy = ttCleanCopy(article);
    holder.append(copy);
    document.body.append(holder);
    ttToast("正在生成图片…");
    const dataUrl = await htmlToImage.toPng(copy, {
      pixelRatio: 2,
      skipFonts: true,
      backgroundColor: getComputedStyle(document.body).backgroundColor,
      imagePlaceholder: "data:image/svg+xml;charset=utf-8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="100%" height="100%" fill="#eeeeee"/><text x="50%" y="50%" text-anchor="middle" fill="#555555" font-family="sans-serif" font-size="18">图片暂不可用</text></svg>'),
    });
    ttDownload(dataUrl, info.handle + "-" + info.id + ".png");
  } catch (err) {
    console.error("[Twitter Tools] image export failed", err);
    ttToast("导出图片失败");
  } finally {
    holder.remove();
  }
}

// Post text to Markdown: links keep their href, emoji images become their alt text.
function ttTextToMd(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue;
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  if (node.tagName === "IMG") return node.alt || "";
  if (node.tagName === "BR") return "\n";
  const inner = Array.from(node.childNodes, ttTextToMd).join("");
  if (node.tagName === "A") {
    const href = node.getAttribute("href") || "";
    return "[" + inner + "](" + (href.startsWith("/") ? "https://x.com" + href : href) + ")";
  }
  return inner;
}

const ttBigImage = (src) => src.replace(/([?&])name=\w+/, "$1name=large");

// Collects text and media for the post itself (root = article, quote = null) or its quoted post.
function ttPartToMd(root, inQuote) {
  const belongs = el => (el.closest("article") !== root || !!el.closest('div[role="link"]')) === inQuote;
  const parts = [];
  const text = Array.from(root.querySelectorAll(TT_POST_TEXT)).find(belongs);
  if (text) parts.push(ttTextToMd(text).trim());
  const images = Array.from(root.querySelectorAll('img[src*="pbs.twimg.com/media/"]'))
    .filter(belongs)
    .map((img) => "![图片](" + ttBigImage(img.src) + ")");
  if (images.length) parts.push(images.join("\n\n"));
  return parts;
}

function ttExportName(root) {
  const name = root.querySelector('[data-anchor-to-hovered-child] [dir="auto"], [data-testid="User-Name"]');
  const display = name?.matches('[data-testid="User-Name"]') ? name.querySelector('div[dir]') || name : name;
  return display?.textContent.trim();
}

function ttExportMarkdown(source) {
  const info = ttStatusInfo(source);
  const article = ttExportCopy(source);
  const name = ttExportName(article) || info.handle;
  const time = info.createdAt;
  const when = time ? new Date(time).toLocaleString("sv-SE").slice(0, 16) : "";
  const blocks = ["**" + name + "** ([@" + info.handle + "](https://x.com/" + info.handle + "))" + (when ? " · " + when : "")];
  blocks.push(...ttPartToMd(article, false));
  if (Array.from(article.querySelectorAll('[data-testid="videoPlayer"], video')).some(el => el.closest("article") === article)) blocks.push("[视频](" + info.url + ")");

  const quote = article.querySelector('div[role="link"]:has([data-testid="tweetText"]), article:has([data-anchor-to-hovered-child])');
  if (quote) {
    const qName = ttExportName(quote);
    const qParts = [qName && "**" + qName + "**", ...ttPartToMd(article, true)].filter(Boolean);
    blocks.push(qParts.join("\n\n").replace(/^(.*)$/gm, (line) => (line ? "> " + line : ">")));
  }
  blocks.push("原帖：" + info.url);

  const blob = new Blob([blocks.join("\n\n") + "\n"], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  ttDownload(url, info.handle + "-" + info.id + ".md");
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Clicking the share button again toggles its menu closed.
function ttCloseMenu() {
  ttShareButton?.click();
}

function ttInjectExport() {
  if (!ttShareButton?.isConnected || ttShareButton.getAttribute("aria-expanded") !== "true") return;
  const modern = ttShareButton.dataset?.engagementAction === "share";
  const dropdown = modern ? document.getElementById(ttShareButton.getAttribute("aria-controls")) :
    document.querySelector('[role="menu"] [data-testid="Dropdown"]');
  if (modern && !dropdown?.matches('[role="menu"][data-share-menu]')) return;
  const template = dropdown?.querySelector('[role="menuitem"]:not([data-tt-export])');
  const article = ttShareButton.closest("article");
  if (!template || !article) return;
  for (const { key, label, icon, run } of TT_EXPORT_ITEMS) {
    const existing = dropdown.querySelector('[data-tt-export="' + key + '"]');
    if (!ttSettings[key]) {
      existing?.remove();
      continue;
    }
    if (existing) continue;
    const item = template.cloneNode(true);
    item.setAttribute("data-tt-export", key);
    item.removeAttribute("id");
    const path = item.querySelector("svg path");
    if (path) path.setAttribute("d", icon);
    const text = item.querySelector(modern ? ":scope > div" : "span");
    if (!text) continue;
    text.textContent = label;
    item.addEventListener("click", (e) => {
      e.stopPropagation();
      ttCloseMenu();
      setTimeout(() => run(article), 100);
    });
    // New menu items have a wrapper inside a scroll container. Stay inside this menu.
    const list = modern && template.parentElement !== dropdown ? template.parentElement.parentElement : dropdown;
    list.append(item);
  }
}

// An orphaned copy keeps its old settings and would re-add items the new copy removes, so it stops instead.
let ttExportQueued = false;
const ttExportObserver = new MutationObserver(() => {
  if (!ttAlive()) return ttExportObserver.disconnect();
  if (ttExportQueued || !ttShareButton) return;
  ttExportQueued = true;
  requestAnimationFrame(() => {
    ttExportQueued = false;
    ttInjectExport();
  });
});
ttExportObserver.observe(document.documentElement, { childList: true, subtree: true });
