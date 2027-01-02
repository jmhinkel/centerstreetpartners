/**
 * content/  ->  dist/
 *
 * Generates the homepage Articles section and one page per article. Article
 * pages reuse the stylesheet, nav and footer lifted straight out of the
 * homepage source, so there is exactly one place where the site's look lives.
 */
import { load } from 'cheerio';
import { readFile, writeFile, mkdir, readdir, cp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const CATEGORY_ORDER = ['Legacy Builders', 'Gold Report', "Jay's Articles"];

const esc = (s = '') =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const prettyDate = (iso) => {
  if (!iso) return '';
  const d = new Date(iso + (iso.length === 10 ? 'T12:00:00Z' : ''));
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
};

const metaLine = (a) =>
  [a.category, prettyDate(a.date), a.issue ? `#${a.issue}` : null].filter(Boolean).join(' · ');

export async function loadArticles(contentDir, imageDir = null) {
  if (!existsSync(contentDir)) return [];
  const dirs = (await readdir(contentDir, { withFileTypes: true })).filter((d) => d.isDirectory());

  const articles = [];
  for (const d of dirs) {
    const metaPath = path.join(contentDir, d.name, 'article.json');
    if (!existsSync(metaPath)) continue;
    const meta = JSON.parse(await readFile(metaPath, 'utf8'));
    const bodyPath = path.join(contentDir, d.name, 'body.html');
    meta.body = existsSync(bodyPath) ? await readFile(bodyPath, 'utf8') : '';

    // The first image in the article becomes its thumbnail on the listing.
    // Derived here rather than stored in article.json so it also works for the
    // articles migrated out of the old hardcoded homepage, which were written
    // before there was any such field.
    const firstImg = /<img\b[^>]*\bsrc="([^"]+)"[^>]*>/i.exec(meta.body);
    meta.heroImage = firstImg ? firstImg[1] : null;
    const firstAlt = firstImg ? /\balt="([^"]*)"/i.exec(firstImg[0]) : null;
    meta.heroAlt = firstAlt?.[1]?.trim() || '';

    // Prefer the small copy the sync writes alongside each image. Articles
    // synced before thumbnails existed have none, so fall back to the full
    // image rather than linking something that isn't there.
    if (meta.heroImage && imageDir) {
      const thumbUrl = meta.heroImage.replace(/(\.[a-z0-9]+)$/i, '-thumb$1');
      meta.heroThumb = existsSync(path.join(imageDir, path.basename(thumbUrl)))
        ? thumbUrl
        : meta.heroImage;
    } else {
      meta.heroThumb = meta.heroImage;
    }

    // Summaries are stored cut to a fixed length, which lands mid-word often
    // enough to be noticeable — a card read "...for precious metals investors,
    // the implica". Back up to the last whole word and mark the cut.
    const tidy = (s) => {
      const t = (s || '').trim();
      if (!t || /[.!?"'\u2019\u201d]$/.test(t)) return t;
      const cut = t.slice(0, t.lastIndexOf(' '));
      return (cut || t).replace(/[,;:\u2014-]$/, '') + '\u2026';
    };

    // A summary of a few words is usually a stray heading line that the
    // converter mistook for the opening paragraph. Fall back to the first
    // paragraph with real prose in it.
    if (!meta.summary || meta.summary.trim().length < 60) {
      const paras = [...meta.body.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
        .map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      const prose = paras.find((t) => t.length > 80 && !/^By\s/i.test(t));
      if (prose) meta.summary = prose.slice(0, 320);
    }
    meta.summary = tidy(meta.summary);

    // One migrated record stores its byline as the author, giving "By By Brad".
    meta.author = (meta.author || '').replace(/^By\s+/i, '');

    articles.push(meta);
  }

  // newest first; undated entries (the old stubs) sink to the bottom
  articles.sort((a, b) => {
    if (!a.date && !b.date) return (b.issue ?? 0) - (a.issue ?? 0);
    if (!a.date) return 1;
    if (!b.date) return -1;
    return b.date.localeCompare(a.date);
  });
  return articles;
}

/**
 * Promotes a different article into the feature card on each visit.
 *
 * Deliberately inline and placed immediately after the card: it runs while the
 * parser is still inside the articles section, so the swap happens before that
 * region paints. Doing this on DOMContentLoaded instead would show the default
 * article, then visibly replace it — a flash and a layout shift on the largest
 * element of the section.
 *
 * The page is static and identical for everyone, so the variation has to come
 * from the browser. Recently shown slugs are kept in localStorage so somebody
 * who comes back — which is most of this audience, since the articles go out
 * by email to the same list — meets something they have not seen rather than
 * the same hero every time.
 *
 * Everything here is best-effort. Without JavaScript, or with storage blocked,
 * the server-rendered newest article stands and the page is correct.
 */
const ROTATE_JS = `
(function () {
  var card = document.querySelector('.article-feature');
  var blob = document.getElementById('csp-rotation');
  if (!card || !blob) return;

  var items;
  try { items = JSON.parse(blob.textContent); } catch (e) { return; }
  if (!items || items.length < 2) return;

  // Captured before the swap overwrites it: this is the row that has to come
  // back into the list when a different article takes the card.
  var defaultSlug = card.getAttribute('data-slug');

  var KEY = 'csp-featured-seen';
  var seen = [];
  try { seen = JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { seen = []; }

  var pool = items.filter(function (a) { return seen.indexOf(a.slug) === -1; });
  if (!pool.length) { pool = items; seen = []; }
  var pick = pool[Math.floor(Math.random() * pool.length)];

  try {
    seen.push(pick.slug);
    localStorage.setItem(KEY, JSON.stringify(seen.slice(-(items.length - 1))));
  } catch (e) {}

  if (pick.slug === card.getAttribute('data-slug')) return;

  card.setAttribute('href', '/articles/' + pick.slug);
  card.setAttribute('data-category', pick.cat);
  card.setAttribute('data-slug', pick.slug);

  var set = function (sel, text) {
    var el = card.querySelector(sel);
    if (el) el.textContent = text;
  };
  // "Latest" is only true of the newest article; saying it of an older one
  // would be a small lie on the most prominent card on the page.
  set('.af-flag', pick.latest ? 'Latest' : 'From the archive');
  set('.section-label', pick.meta);
  set('h3', pick.title);
  set('.af-text p', pick.summary);

  var shot = card.querySelector('.af-shot');
  var img = shot && shot.querySelector('img');
  if (pick.img && img) {
    img.setAttribute('src', pick.img);
    img.setAttribute('alt', pick.alt);
    card.classList.add('has-shot');
    shot.hidden = false;
  } else if (shot) {
    card.classList.remove('has-shot');
    shot.hidden = true;
    // Drop the source too, so nothing stale can be shown or fetched.
    if (img) { img.removeAttribute('src'); img.setAttribute('alt', ''); }
  }

  // Keep the list below honest: reveal the article we demoted, hide the one
  // we promoted. This runs mid-parse, so those rows do not exist yet and
  // cannot be touched directly — a stylesheet reaches them anyway, and keeps
  // the list correct from its very first paint. The filter script reconciles
  // the attributes once the DOM is complete and drops this rule.
  var css = document.createElement('style');
  css.id = 'csp-rot';
  css.textContent =
    '.article-row[data-slug="' + pick.slug + '"]{display:none!important}' +
    '.article-row[data-slug="' + defaultSlug + '"]{display:flex!important}';
  document.head.appendChild(css);
  window.__cspRotated = pick.slug;
})();`;

function articlesSection(articles) {
  const readable = articles.filter((a) => a.status !== 'stub' && a.body.trim());
  const stubs = articles.filter((a) => a.status === 'stub' || !a.body.trim());
  const featured = readable.find((a) => a.featured) ?? readable[0];

  const present = CATEGORY_ORDER.filter((c) => readable.some((a) => a.category === c));
  const extra = [...new Set(readable.map((a) => a.category))].filter((c) => !CATEGORY_ORDER.includes(c));
  const categories = [...present, ...extra];

  const filters = categories.length > 1
    ? `
      <div class="article-filters" role="group" aria-label="Filter articles by category">
        <button type="button" class="article-filter is-active" data-filter="all">All<span class="af-count">${readable.length}</span></button>
${categories.map((c) => `        <button type="button" class="article-filter" data-filter="${esc(c)}">${esc(c)}<span class="af-count">${readable.filter((a) => a.category === c).length}</span></button>`).join('\n')}
      </div>`
    : '';

  const featuredCard = featured
    ? `
      <a class="article-feature${featured.heroImage ? ' has-shot' : ''}" href="/articles/${esc(featured.slug)}" data-category="${esc(featured.category)}" data-slug="${esc(featured.slug)}">
        <span class="af-flag">${featured === readable[0] ? 'Latest' : 'Featured'}</span>
${featured.heroImage
  ? `        <span class="af-shot"><img src="${esc(featured.heroThumb)}" alt="${esc(featured.heroAlt)}" width="640" loading="lazy" decoding="async"></span>`
  // Rendered empty rather than omitted: an article with no picture must still
  // leave the slot in place, or rotating to one that has a picture would have
  // nowhere to put it.
  : `        <span class="af-shot" hidden><img alt="" width="640" loading="lazy" decoding="async"></span>`}
        <span class="af-text">
          <span class="section-label">${esc(metaLine(featured))}</span>
          <h3>${esc(featured.title)}</h3>
          <p>${esc(featured.summary)}</p>
          <span class="af-go">Read the article &rarr;</span>
        </span>
      </a>`
    : '';

  // Every readable article gets a row, including the one in the feature card.
  // That row ships hidden; when the rotation promotes a different article the
  // script simply swaps which row is hidden, so nothing is ever listed twice
  // and nothing has to be built in the browser.
  const rows = readable.map((a) => `
        <a class="article-row" href="/articles/${esc(a.slug)}" data-category="${esc(a.category)}" data-slug="${esc(a.slug)}" data-dupe="${a === featured ? '1' : '0'}">
          <span class="ar-meta">${esc(metaLine(a))}</span>
${a.heroImage ? `          <span class="ar-shot"><img src="${esc(a.heroThumb)}" alt="${esc(a.heroAlt)}" width="640" loading="lazy" decoding="async"></span>` : '          <span class="ar-shot is-blank" aria-hidden="true"></span>'}
          <span class="ar-body">
            <span class="ar-title">${esc(a.title)}</span>
            <span class="ar-summary">${esc(a.summary)}</span>
          </span>
        </a>`).join('');

  const stubBlock = stubs.length
    ? `
      <div class="article-stubs">
        <div class="section-label">Back issues available on request</div>
        <ul>
${stubs.map((a) => `          <li><span>${esc(metaLine(a) || a.category + (a.issue ? ` · #${a.issue}` : ''))}</span> ${esc(a.title)}</li>`).join('\n')}
        </ul>
        <p><a href="#contact">Get in touch</a> and we'll send you any of these.</p>
      </div>`
    : '';

  // Eyebrow and standfirst are new copy; the "Articles" heading itself is not.
  const intro = includePendingCopy()
    ? `    <div class="section-label">Insights &amp; Commentary</div>
    <h2 class="section-title">Articles</h2>
    <div class="divider"></div>
    <p class="articles-intro">Writing on monetary history, wealth preservation, and stewardship from Brad Skiles and Jay Hinkel.</p>`
    : `    <h2 class="section-title">Articles</h2>
    <div class="divider"></div>`;

  // Everything the browser needs to promote a different article, as data
  // rather than markup — one small blob instead of eight duplicate hero cards.
  const rotationData = readable.map((a, i) => ({
    slug: a.slug,
    title: a.title,
    summary: a.summary,
    meta: metaLine(a),
    cat: a.category,
    img: a.heroThumb || '',
    alt: a.heroAlt || '',
    latest: i === 0,
  }));

  const rotation = readable.length > 1
    ? `
      <script type="application/json" id="csp-rotation">${JSON.stringify(rotationData).replace(/</g, '\\u003c')}</script>
      <script>${ROTATE_JS}</script>`
    : '';

  return `
  <div class="container">
${intro}
${featuredCard}
${rotation}
${filters}
      <div class="article-list">${rows}
      </div>
      <p class="article-empty" hidden>No articles in this category yet.</p>
${stubBlock}
  </div>`;
}

const ARTICLES_CSS = `
  /* ── ARTICLES: listing ── */
  .articles-intro { max-width: 620px; color: var(--muted); font-size: 0.95rem; line-height: 1.85; }
  .article-feature {
    display: block; position: relative; margin-top: 2.5rem; padding: 2rem 2.25rem;
    background: var(--cream); border: 1px solid var(--border); border-left: 3px solid var(--gold);
    text-decoration: none; color: inherit; transition: transform 0.25s, box-shadow 0.25s;
  }
  .article-feature:hover { transform: translateY(-2px); box-shadow: 0 12px 30px rgba(28,22,18,0.10); }
  .article-feature .af-flag {
    position: absolute; top: 0; right: 0; background: var(--gold); color: #fff;
    font-size: 0.6rem; letter-spacing: 0.2em; text-transform: uppercase; padding: 0.3rem 0.8rem;
  }
  .article-feature h3 {
    font-family: var(--font-display); font-size: clamp(1.4rem, 3vw, 2rem); font-weight: 600;
    color: var(--deep); line-height: 1.25; margin-bottom: 0.75rem;
  }
  .article-feature p { font-size: 0.92rem; line-height: 1.8; color: var(--muted); margin-bottom: 1.25rem; }
  .af-go { font-size: 0.68rem; letter-spacing: 0.18em; text-transform: uppercase; color: var(--gold); font-weight: 500; }

  .article-filters { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 2.5rem 0 0.5rem; }
  .article-filter {
    display: inline-flex; align-items: center; gap: 0.5rem;
    background: transparent; border: 1px solid var(--border); color: var(--muted);
    font-family: var(--font-body); font-size: 0.7rem; font-weight: 500;
    letter-spacing: 0.14em; text-transform: uppercase; padding: 0.55rem 1rem;
    cursor: pointer; transition: all 0.2s;
  }
  .article-filter:hover { border-color: var(--gold); color: var(--gold); }
  .article-filter.is-active { background: var(--deep); border-color: var(--deep); color: #fff; }
  .af-count { font-size: 0.62rem; opacity: 0.6; }

  /* The category filter sets .hidden on rows it wants gone. The browser's own
     [hidden] rule is display:none, but an author rule like the display:flex
     below outranks it, so the rows stayed visible and the filter looked dead.
     Say it explicitly instead of relying on the user-agent stylesheet. */
  .article-row[hidden], .article-feature[hidden] { display: none !important; }

  /* The row whose article is currently in the feature card. Hidden by rule
     rather than by the hidden attribute, because the rotation script runs
     before these rows are parsed and can only reach them through CSS. */
  .article-row[data-dupe="1"] { display: none !important; }

  /* ── listing thumbnails ── */
  /* Image column first, because .af-shot precedes .af-text in the markup.
     The text needs the wide track — at 15rem it wrapped the headline to four lines. */
  .article-feature.has-shot { display: grid; grid-template-columns: 16rem minmax(0, 1fr); gap: 2rem; align-items: center; }
  .af-shot { display: block; overflow: hidden; border-radius: 2px; background: var(--cream); }
  /* Same trap as the rows: this display:block beats the browser's [hidden]
     rule, so rotating to an article with no picture left the previous
     article's photo on screen beside it. */
  .af-shot[hidden] { display: none !important; }
  .af-shot img { display: block; width: 100%; height: 11rem; object-fit: cover; }
  .af-text { display: block; min-width: 0; }

  .ar-shot { flex: 0 0 5.5rem; height: 3.75rem; overflow: hidden; border-radius: 2px; background: var(--cream); align-self: center; }
  .ar-shot img { display: block; width: 100%; height: 100%; object-fit: cover; }
  /* Keeps every title on the same left edge whether or not it has a picture. */
  .ar-shot.is-blank { background: transparent; }

  @media (max-width: 700px) {
    .article-feature.has-shot { grid-template-columns: 1fr; gap: 1.25rem; }
    .af-shot { order: -1; }
    .af-shot img { max-height: 11rem; }
    .ar-shot { display: none; }
  }

  .article-list { margin-top: 1.5rem; border-top: 1px solid var(--border); }
  .article-row {
    display: flex; flex-wrap: wrap; gap: 0.35rem 1.5rem; align-items: baseline;
    padding: 1.15rem 0.25rem; border-bottom: 1px solid rgba(155,28,28,0.10);
    text-decoration: none; color: var(--text); transition: padding-left 0.2s, color 0.2s;
  }
  .article-row:hover { color: var(--gold); padding-left: 0.6rem; }
  .ar-meta { flex: 0 0 13rem; font-size: 0.66rem; letter-spacing: 0.16em; text-transform: uppercase; color: var(--muted); }
  .ar-body { flex: 1 1 20rem; }
  .ar-title { display: block; font-family: var(--font-display); font-size: 1.15rem; font-weight: 600; line-height: 1.3; }
  .ar-summary { display: block; font-size: 0.85rem; line-height: 1.7; color: var(--muted); margin-top: 0.25rem; }
  .article-empty { margin-top: 1.5rem; font-size: 0.9rem; color: var(--muted); font-style: italic; }

  .article-stubs { margin-top: 3rem; padding-top: 1.75rem; border-top: 1px solid var(--border); }
  .article-stubs ul { list-style: none; margin-top: 0.5rem; }
  .article-stubs li { font-size: 0.88rem; color: var(--text); padding: 0.4rem 0; }
  .article-stubs li span { display: inline-block; min-width: 11rem; font-size: 0.66rem; letter-spacing: 0.14em; text-transform: uppercase; color: var(--muted); }
  .article-stubs p { margin-top: 1rem; font-size: 0.85rem; color: var(--muted); }
  .article-stubs a { color: var(--gold); }

  @media (max-width: 700px) {
    .ar-meta { flex-basis: 100%; }
    .article-stubs li span { display: block; min-width: 0; }
  }

  /* ── ARTICLES: single page ── */
  .article-page { padding-top: 8rem; }
  .article-page .container { max-width: 720px; }
  .article-back { display: inline-block; font-size: 0.68rem; letter-spacing: 0.18em; text-transform: uppercase; color: var(--muted); text-decoration: none; margin-bottom: 1.5rem; }
  .article-back:hover { color: var(--gold); }
  .article-page h1 { font-family: var(--font-display); font-size: clamp(1.9rem, 4.5vw, 2.9rem); font-weight: 600; color: var(--deep); line-height: 1.18; margin-bottom: 0.75rem; }
  .article-byline { font-size: 0.78rem; letter-spacing: 0.1em; text-transform: uppercase; color: var(--muted); font-weight: 500; margin-bottom: 1.25rem; }

  .article-share { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
  .article-share[data-place="top"] { margin-bottom: 2.5rem; }
  .article-share[data-place="bottom"] { margin-top: 3rem; padding-top: 1.75rem; border-top: 1px solid var(--border); }
  .article-share[data-place="bottom"] + .article-next { margin-top: 1.75rem; }
  .as-label { font-size: 0.68rem; letter-spacing: 0.18em; text-transform: uppercase; color: var(--muted); margin-right: 0.35rem; }
  .article-share a, .article-share button, .article-share summary {
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: 1px solid var(--border); color: var(--muted);
    font-family: var(--font-body); font-size: 0.7rem; font-weight: 500; line-height: 1;
    letter-spacing: 0.1em; text-decoration: none; padding: 0.65rem 0.9rem;
    cursor: pointer; transition: color 0.2s, border-color 0.2s;
  }
  .article-share a:hover, .article-share button:hover, .article-share summary:hover, .as-mail[open] summary { border-color: var(--gold); color: var(--gold); }
  .article-share a:focus-visible, .article-share button:focus-visible, .article-share summary:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; }
  .article-share button[data-share="copy"] { min-width: 6.5rem; }
  .article-share [hidden] { display: none !important; }
  .as-status { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .as-status.is-visible { position: static; width: auto; height: auto; clip-path: none; font-size: 0.8rem; color: var(--muted); overflow-wrap: anywhere; }
  .as-mail { position: relative; }
  .article-share summary { list-style: none; }
  .article-share summary::-webkit-details-marker { display: none; }
  .as-menu {
    position: absolute; top: calc(100% + 0.35rem); left: 0; z-index: 20; min-width: 10rem;
    background: var(--warm-white); border: 1px solid var(--border); box-shadow: 0 8px 24px rgba(28,22,18,0.14);
  }
  .article-share .as-menu a { display: block; border: 0; padding: 0.8rem 1rem; white-space: nowrap; }
  .article-share .as-menu a:hover { background: var(--cream); }
  .article-share .as-mailto { display: none; }
  @media (pointer: coarse) {
    .article-share a, .article-share button { min-height: 44px; }
    .article-share .as-mailto { display: inline-flex; }
    .article-share .as-mail { display: none; }
  }
  .article-content p { font-size: 0.95rem; line-height: 1.9; color: var(--text); margin-bottom: 1.15rem; }
  .article-content h3 { font-family: var(--font-display); font-size: 1.45rem; color: var(--deep); margin: 2.25rem 0 0.85rem; }
  .article-content h4 { font-family: var(--font-display); font-size: 1.15rem; color: var(--deep); margin: 1.75rem 0 0.6rem; }
  .article-content ul, .article-content ol { margin: 0 0 1.15rem 1.5rem; }
  .article-content li { font-size: 0.95rem; line-height: 1.9; color: var(--text); padding: 0.15rem 0; }
  .article-content blockquote {
    border-left: 3px solid var(--gold); background: var(--cream);
    padding: 1.1rem 1.5rem; margin: 1.75rem 0; font-style: italic; color: var(--text); font-size: 0.95rem; line-height: 1.85;
  }
  .article-content img { max-width: 100%; height: auto; margin: 1.75rem auto; display: block; box-shadow: 0 4px 16px rgba(28,22,18,0.12); }
  .article-content .article-closing { border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); padding: 1.25rem 0; margin: 2rem 0; }
  .article-content .article-closing p { margin: 0; font-family: var(--font-display); font-size: 1.15rem; color: var(--deep); }
  .article-disclosure { margin-top: 2.5rem; padding-top: 1.25rem; border-top: 1px solid var(--border); font-size: 0.72rem; line-height: 1.7; color: var(--muted); }
  .article-review-flag { background: #fff4e5; border-left: 3px solid #d68910; padding: 0.9rem 1.2rem; margin-bottom: 2rem; font-size: 0.82rem; color: #7a5b12; }
  .article-next { margin-top: 3rem; padding-top: 1.75rem; border-top: 1px solid var(--border); display: flex; flex-wrap: wrap; gap: 1rem 2rem; justify-content: space-between; }
  .article-next a { font-size: 0.8rem; color: var(--gold); text-decoration: none; }
  .article-next a:hover { text-decoration: underline; }
`;

const FILTER_JS = `
<script>
  (function () {
    const buttons = document.querySelectorAll('.article-filter');
    const rows = document.querySelectorAll('.article-row, .article-feature');
    const empty = document.querySelector('.article-empty');

    // The rotation hid the promoted article's row with a temporary stylesheet,
    // because that row had not been parsed when it ran. Now that it has, move
    // that state onto the attributes the filter works with and drop the rule,
    // so there is one mechanism rather than two fighting over display.
    if (window.__cspRotated) {
      rows.forEach(function (row) {
        if (!row.classList.contains('article-row')) return;
        row.dataset.dupe = row.dataset.slug === window.__cspRotated ? '1' : '0';
      });
      const tmp = document.getElementById('csp-rot');
      if (tmp) tmp.remove();
    }

    if (!buttons.length) return;

    buttons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const want = btn.dataset.filter;
        buttons.forEach(function (b) { b.classList.toggle('is-active', b === btn); });
        let shown = 0;
        rows.forEach(function (row) {
          // data-dupe marks the row whose article is currently in the feature
          // card. It stays hidden whatever the filter says, or the rotation
          // would make that article appear twice.
          const dupe = row.dataset.dupe === '1';
          const match = want === 'all' || row.dataset.category === want;
          row.hidden = !match || dupe;
          if (match && !dupe) shown++;
        });
        if (empty) empty.hidden = shown > 0;
      });
    });
  })();
</script>`;

/** Articles without share buttons, by Drive file so a rename keeps the setting. */
const NO_SHARE = new Set([
  '1MdunupoYx0cvWhLQ45F9-oMxg0VU7AIF', // Passing Down: awaiting compliance check
]);

/**
 * Share links for an article page. Plain links rather than the networks' own
 * widgets, which load scripts that track every reader whether they share or not.
 * The Share and Copy buttons need JavaScript, so they ship hidden.
 */
function shareBar(article, url, place) {
  if (NO_SHARE.has(article.driveFileId)) return '';
  const u = encodeURIComponent(url);
  const t = encodeURIComponent(article.title);
  const links = [
    ['linkedin', 'LinkedIn', `https://www.linkedin.com/sharing/share-offsite/?url=${u}`],
    ['facebook', 'Facebook', `https://www.facebook.com/sharer/sharer.php?u=${u}`],
    ['x', 'X', `https://x.com/intent/post?url=${u}&text=${t}`],
  ];
  // A mailto link does nothing on a computer with no mail program set up, which
  // is most people who read email in a browser. They get a menu instead; phones
  // keep the plain link, which opens their mail app.
  const body = `${t}%0A%0A${u}`;
  const mailto = `mailto:?subject=${t}&body=${body}`;
  const mail = [
    ['gmail', 'Gmail', `https://mail.google.com/mail/?view=cm&fs=1&su=${t}&body=${body}`],
    ['outlook', 'Outlook.com', `https://outlook.live.com/mail/0/deeplink/compose?subject=${t}&body=${body}`],
    ['outlook-work', 'Outlook (work)', `https://outlook.office.com/mail/deeplink/compose?subject=${t}&body=${body}`],
    ['yahoo', 'Yahoo Mail', `https://compose.mail.yahoo.com/?subject=${t}&body=${body}`],
    ['app', 'Email app', mailto],
  ];
  return `
    <div class="article-share" role="group" aria-label="Share this article" data-place="${place}" data-url="${esc(url)}" data-title="${esc(article.title)}">
      <span class="as-label">Share</span>
      <button type="button" data-share="native" hidden>Share&hellip;</button>
${links.map(([id, name, href]) => `      <a data-share="${id}" href="${esc(href)}" target="_blank" rel="noopener" aria-label="Share by ${name}">${name}</a>`).join('\n')}
      <a class="as-mailto" data-share="email" href="${esc(mailto)}" aria-label="Share by Email">Email</a>
      <details class="as-mail">
        <summary aria-label="Share by Email">Email</summary>
        <div class="as-menu">
${mail.map(([id, name, href]) => `          <a data-share="email-${id}" href="${esc(href)}"${id === 'app' ? '' : ' target="_blank" rel="noopener"'}>${name}</a>`).join('\n')}
        </div>
      </details>
      <button type="button" data-share="copy" hidden>Copy link</button>
      <span class="as-status" role="status"></span>
    </div>`;
}

const SHARE_JS = `
<script>
  (function () {
    document.querySelectorAll('.article-share').forEach(function (bar) {
      const url = bar.dataset.url, title = bar.dataset.title;
      const native = bar.querySelector('[data-share="native"]');
      const copy = bar.querySelector('[data-share="copy"]');
      const status = bar.querySelector('.as-status');
      const track = function (method) {
        if (typeof gtag === 'function') {
          gtag('event', 'share', { method: method, content_type: 'article', item_id: url.split('/').pop(), placement: bar.dataset.place });
        }
      };

      bar.querySelectorAll('a').forEach(function (a) {
        a.addEventListener('click', function () { track(a.dataset.share); });
      });

      const menu = bar.querySelector('.as-mail');
      document.addEventListener('click', function (e) {
        if (!menu.contains(e.target) || e.target.closest('.as-menu a')) menu.open = false;
      });
      menu.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); }
      });

      // The phone's own share sheet reaches texts and WhatsApp. Desktop ones
      // are poor and only duplicate the links, so touch devices only.
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        native.hidden = false;
        native.addEventListener('click', function () {
          navigator.share({ title: title, url: url }).then(function () { track('native'); }, function () {});
        });
      }

      copy.hidden = false;
      let timer;
      copy.addEventListener('click', async function () {
        try {
          await navigator.clipboard.writeText(url);
          copy.textContent = 'Copied';
          status.textContent = 'Link copied';
          track('copy');
        } catch (e) {
          // Clipboard blocked: show the address so it can be copied by hand.
          status.textContent = url;
          status.classList.add('is-visible');
          return;
        }
        clearTimeout(timer);
        timer = setTimeout(function () { copy.textContent = 'Copy link'; status.textContent = ''; }, 2000);
      });
    });
  })();
</script>`;

function articlePage({ shell, article, all }) {
  const $ = load(shell, null, true);
  const idx = all.indexOf(article);
  const prev = all[idx - 1];
  const next = all[idx + 1];

  const url = `https://cspwired.com/articles/${article.slug}`;
  // Each article's own opening image, so a shared link shows the article
  // rather than the same firm logo eight times over. Falls back to the site
  // card for articles with no picture.
  const shareImage = article.heroImage
    ? `https://cspwired.com${article.heroImage}`
    : 'https://cspwired.com/og-image.jpg';

  $('title').text(`${article.title} | Center Street Partners`);
  $('meta[name="description"]').attr('content', article.summary.slice(0, 300));
  $('meta[property="og:title"]').attr('content', article.title);
  $('meta[property="og:description"]').attr('content', article.summary.slice(0, 300));
  $('meta[property="og:url"]').attr('content', url);
  $('meta[property="og:image"]').attr('content', shareImage);
  $('meta[name="twitter:title"]').attr('content', article.title);
  $('meta[name="twitter:description"]').attr('content', article.summary.slice(0, 300));
  $('meta[name="twitter:image"]').attr('content', shareImage);
  $('link[rel="canonical"]').attr('href', url);

  // Dates let search results show how current a piece is. Appended rather than
  // set, because the shell these pages are built from has no article tags.
  const published = article.date ? `${article.date}T09:00:00-05:00` : null;
  const modified = article.driveModified || published;
  $('meta[property="og:type"]').attr('content', 'article');
  const extraMeta = [
    published ? `<meta property="article:published_time" content="${published}">` : '',
    modified ? `<meta property="article:modified_time" content="${modified}">` : '',
    `<meta property="article:section" content="${esc(article.category)}">`,
    `<meta property="article:author" content="${esc(article.author)}">`,
  ].filter(Boolean).join('\n');
  $('head').append(extraMeta);

  // The homepage's local-business schema does not describe an article.
  $('script[type="application/ld+json"]').first().replaceWith(
    `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: article.title,
      // Google wants the image on the Article itself, not only in the page's
      // social tags, for an article to be eligible for rich results.
      image: article.heroImage ? [`https://cspwired.com${article.heroImage}`] : undefined,
      datePublished: published || undefined,
      dateModified: modified || undefined,
      articleSection: article.category,
      author: { '@type': 'Person', name: article.author },
      publisher: {
        '@type': 'Organization',
        name: 'Center Street Partners',
        logo: { '@type': 'ImageObject', url: 'https://cspwired.com/og-image.jpg' },
      },
      description: article.summary,
      mainEntityOfPage: url,
    })}</script>`
  );

  const reviewFlag = article.needsReview
    ? `<div class="article-review-flag"><strong>Unreviewed conversion.</strong> This article came from a PDF, so its formatting is approximate. Replace the file in Drive with the Word or Google Doc original for a faithful version.</div>`
    : '';

  $('#article-main').replaceWith(`
<section class="article-page">
  <div class="container">
    <a class="article-back" href="/#articles">&larr; All articles</a>
    ${reviewFlag}
    <div class="section-label">${esc(metaLine(article))}</div>
    <h1>${esc(article.title)}</h1>
    <p class="article-byline">By ${esc(article.author)}</p>
${shareBar(article, url, 'top')}
    <div class="article-content">
${article.body}
    </div>
${shareBar(article, url, 'bottom')}
    <div class="article-next">
      ${prev ? `<a href="/articles/${esc(prev.slug)}">&larr; ${esc(prev.title)}</a>` : '<span></span>'}
      ${next ? `<a href="/articles/${esc(next.slug)}">${esc(next.title)} &rarr;</a>` : '<span></span>'}
    </div>
  </div>
</section>`);
  $('body').append(SHARE_JS);

  return $.html();
}

/**
 * The source page inlines every image as base64 — including two 103KB hero
 * backgrounds inside the stylesheet, which sub-pages never display. Writing them
 * out as real files shrinks every page and lets the browser cache them across
 * the site instead of re-downloading them with each HTML document.
 */
async function externaliseInlineImages(html, assetDir) {
  await mkdir(assetDir, { recursive: true });
  const seen = new Map();
  let written = 0, saved = 0;

  const out = await replaceAsync(html, /data:(image\/[a-z.+-]+|application\/pdf);base64,([A-Za-z0-9+/=]{200,})/gi,
    async (whole, mime, b64) => {
      if (seen.has(b64)) return seen.get(b64);
      const buf = Buffer.from(b64, 'base64');
      const type = mime.split('/')[1];
      const ext = mime === 'application/pdf' ? 'pdf'
        : buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg'
        : buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png'
        : type.replace('+xml', '').replace('jpeg', 'jpg').replace('x-icon', 'ico');
      const prefix = ext === 'pdf' ? 'doc' : 'img';
      const name = `${prefix}-${createHash('sha1').update(buf).digest('hex').slice(0, 10)}.${ext}`;
      await writeFile(path.join(assetDir, name), buf);
      const url = `/assets/${name}`;
      seen.set(b64, url);
      written += 1;
      saved += whole.length - url.length;
      return url;
    });

  return { html: out, written, saved };
}

/** String.replace with an async replacer. */
async function replaceAsync(str, re, fn) {
  const jobs = [];
  str.replace(re, (...args) => { jobs.push(fn(...args)); return ''; });
  const values = await Promise.all(jobs);
  let i = 0;
  return str.replace(re, () => values[i++]);
}

/**
 * Marketing copy written for the rebuild that has not been through compliance
 * review yet. Blocks between the PENDING-REVIEW markers are cut from the build
 * unless this is switched on, so the structural work (article URLs, page
 * weight, navigation) can ship without waiting on the new wording.
 *
 * To release it once compliance signs off:
 *   locally   -> npm run build:local -- --with-pending-copy
 *   on Netlify-> set INCLUDE_PENDING_COPY=1 in the site's environment variables
 */
export const includePendingCopy = () =>
  process.argv.includes('--with-pending-copy') || process.env.INCLUDE_PENDING_COPY === '1';

const PENDING_BLOCK = /<!--PENDING-REVIEW-->[\s\S]*?<!--\/PENDING-REVIEW-->/g;
const PENDING_MARKER = /<!--\/?PENDING-REVIEW-->/g;

/** Drop the unreviewed blocks, or just the markers when the copy is released. */
function applyPendingPolicy(html) {
  return includePendingCopy()
    ? html.replace(PENDING_MARKER, '')
    : html.replace(PENDING_BLOCK, '');
}

export async function render({ root, contentDir, distDir }) {
  const siteDir = path.join(root, 'site');
  const raw = applyPendingPolicy(await readFile(path.join(siteDir, 'index.source.html'), 'utf8'));
  const articles = await loadArticles(contentDir, path.join(root, 'site', 'articles', 'images'));

  await rm(distDir, { recursive: true, force: true });
  await mkdir(path.join(distDir, 'articles'), { recursive: true });

  const extracted = await externaliseInlineImages(raw, path.join(distDir, 'assets'));
  const source = extracted.html;
  console.log(`  extracted ${extracted.written} inline image(s) to /assets (${Math.round(extracted.saved / 1024)} KB out of the HTML)`);

  // ---- homepage ----
  const $ = load(source);
  $('style').first().append(ARTICLES_CSS);
  $('#articles').html(articlesSection(articles));
  // the old inline articles are gone, so their expand/collapse handlers go too
  $('script').each((_, el) => {
    if (/expandArticle|collapseArticle/.test($(el).html() ?? '')) $(el).remove();
  });
  $('body').append(FILTER_JS);
  await writeFile(path.join(distDir, 'index.html'), $.html(), 'utf8');

  // ---- article pages, built from the homepage shell ----
  const $shell = load(source);
  $shell('style').first().append(ARTICLES_CSS);
  $shell('section, .trust-strip, .scroll-hint').remove();
  // drop the expand/collapse handlers that belonged to the old inline articles
  $shell('script').each((_, el) => {
    if (/expandArticle|collapseArticle/.test($shell(el).html() ?? '')) $shell(el).remove();
  });
  $shell('nav').after('<div id="article-main"></div>');
  // in-page nav links have to point back at the homepage from a sub-page
  $shell('.nav-links a[href^="#"], .footer-links a[href^="#"]').each((_, el) => {
    const href = $shell(el).attr('href');
    if (href && href !== '#') $shell(el).attr('href', `/${href}`);
  });
  $shell('.nav-brand').attr('href', '/');
  const shell = $shell.html();

  const readable = articles.filter((a) => a.status !== 'stub' && a.body.trim());
  for (const article of readable) {
    const html = articlePage({ shell, article, all: readable });
    await writeFile(path.join(distDir, 'articles', `${article.slug}.html`), html, 'utf8');
  }

  // ---- static passthrough ----
  const landingFrom = path.join(siteDir, 'landing-page.html');
  if (existsSync(landingFrom)) {
    // same treatment as the homepage: pull its inline base64 out into /assets
    const landing = await externaliseInlineImages(await readFile(landingFrom, 'utf8'), path.join(distDir, 'assets'));
    await writeFile(path.join(distDir, 'landing-page.html'), landing.html, 'utf8');
    console.log(`  landing page: ${landing.written} inline image(s) extracted (${Math.round(landing.saved / 1024)} KB)`);
  }
  for (const asset of ['og-image.jpg', 'robots.txt']) {
    const from = path.join(siteDir, asset);
    if (existsSync(from)) await cp(from, path.join(distDir, asset));
  }
  const imagesFrom = path.join(siteDir, 'articles', 'images');
  if (existsSync(imagesFrom)) {
    await cp(imagesFrom, path.join(distDir, 'articles', 'images'), { recursive: true });
  }

  // ---- sitemap now that every article has its own URL ----
  const urls = [
    { loc: 'https://cspwired.com/', priority: '1.0', freq: 'weekly' },
    { loc: 'https://cspwired.com/landing-page', priority: '0.8', freq: 'monthly' },
    ...readable.map((a) => ({
      loc: `https://cspwired.com/articles/${a.slug}`,
      priority: '0.7',
      freq: 'yearly',
      lastmod: a.date || undefined,
    })),
  ];
  await writeFile(
    path.join(distDir, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      urls.map((u) =>
        `  <url>\n    <loc>${u.loc}</loc>\n` +
        (u.lastmod ? `    <lastmod>${u.lastmod}</lastmod>\n` : '') +
        `    <changefreq>${u.freq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
      ).join('\n') +
      `\n</urlset>\n`,
    'utf8'
  );

  // ---- _headers / _redirects ----
  // netlify.toml sits at the repo root, which a drag-and-drop deploy never
  // uploads — only the contents of dist/ are sent. These two files carry the
  // same rules inside the publish folder, so manual deploys keep the immutable
  // asset caching and the extensionless article URLs. They are harmless when
  // Netlify builds from git, where netlify.toml applies as well.
  await writeFile(
    path.join(distDir, '_headers'),
    [
      '# Filenames are content-hashed, so these can be cached indefinitely.',
      '/assets/*',
      '  Cache-Control: public, max-age=31536000, immutable',
      '/articles/images/*',
      '  Cache-Control: public, max-age=31536000, immutable',
      '',
    ].join('\n'),
    'utf8'
  );
  const liveSlugs = new Set(readable.map((a) => a.slug));
  const renamed = readable.flatMap((a) => (a.aliases ?? [])
    .filter((old) => !liveSlugs.has(old))
    .map((old) => `/articles/${old}    /articles/${a.slug}    301!`));
  await writeFile(
    path.join(distDir, '_redirects'),
    [
      '# Renamed articles. First, because the first matching rule wins.',
      ...renamed,
      '# Serve articles/<slug>.html at the canonical extensionless URL.',
      '/articles/:slug    /articles/:slug.html    200',
      '/landing-page      /landing-page.html      200',
      '',
    ].join('\n'),
    'utf8'
  );

  // ---- drop assets nothing links to ----
  // Images from the old inline articles get extracted before that markup is
  // replaced, so some land in /assets with no page left referencing them.
  const pages = [];
  const collect = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await collect(full);
      else if (/\.(html|xml|css)$/i.test(entry.name)) pages.push(await readFile(full, 'utf8'));
    }
  };
  await collect(distDir);
  const allText = pages.join('\n');

  let pruned = 0;
  // Article images are pruned here as well as in the sync, because a renamed
  // article leaves its old pictures in the repo and they would otherwise be
  // deployed forever. Keeping it at the dist stage means the deployed site is
  // correct even when the committed folder has not caught up yet.
  for (const [dir, prefix] of [
    [path.join(distDir, 'assets'), '/assets'],
    [path.join(distDir, 'articles', 'images'), '/articles/images'],
  ]) {
    if (!existsSync(dir)) continue;
    for (const name of await readdir(dir)) {
      if (!allText.includes(`${prefix}/${name}`)) {
        await rm(path.join(dir, name));
        pruned += 1;
      }
    }
  }
  if (pruned) console.log(`  pruned ${pruned} unreferenced asset(s)`);

  return { articles, readable };
}
