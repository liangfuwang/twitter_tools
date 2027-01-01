// Shared DOM adapters for X's original timeline and app-frame layout. A quote is a separate
// article on the new site. Some timeline items also have an outer article wrapping the actual post.
const TT_POST_TEXT = '[data-testid="tweetText"], [dir="auto"].whitespace-pre-wrap';

function ttPostArticles() {
  return new Set([...document.querySelectorAll('article[data-testid="tweet"], article [data-engagement-action="share"]')]
    .map(node => node.closest("article")).filter(article => article && !article.closest("[data-tt-export-copy]")));
}

function ttPostName(article) {
  const name = article.querySelector('[data-testid="User-Name"]') || article.querySelector('[data-anchor-to-hovered-child]');
  return name?.closest("article") === article ? name : null;
}

// Only a post's own time link may supply its ID. Ignore status links embedded in the body.
function ttPostStatus(article) {
  const own = el => el.closest("article") === article && !el.closest('div[role="link"]');
  const time = Array.from(article.querySelectorAll("time")).find(own);
  const link = time?.closest("a") || Array.from(article.querySelectorAll('a[href*="/status/"]')).find(el =>
    own(el) && el.hasAttribute("data-base-ui-tooltip-trigger") && !el.closest(TT_POST_TEXT) &&
    /^\/\w+\/status\/\d+$/.test(el.getAttribute("href")));
  const match = link?.getAttribute("href")?.match(/^\/(\w+)\/status\/(\d+)(?:[/?#]|$)/);
  if (!match) return null;
  const [, handle, id] = match;
  return { handle, id, url: "https://x.com/" + handle + "/status/" + id,
    createdAt: time?.getAttribute("datetime") || ttPostDate(id) };
}
