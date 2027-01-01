/**
 * Pulls the article library down from Google Drive into content/.
 *
 * Expected folder layout in Drive (folder name = category, so there is no
 * metadata form to fill in — where you put the file IS the category):
 *
 *   Center Street Partners Articles/
 *     Drafts/                  <- ignored; work in progress lives here
 *     Published/
 *       Legacy Builders/
 *       Gold Report/
 *       Jay's Articles/
 *
 * Filenames may optionally lead with a date and issue number:
 *   "2026-04-10 #22 Why Finance Is Just As Important.docx"
 *   "Wars and Rumors of Wars.docx"
 * Anything omitted falls back to Drive's own modified date.
 *
 * Drive is the authoring surface, but content/ is committed to the repo — so
 * every published version is in Git history, which is also the audit trail.
 */
import { google } from 'googleapis';
import { writeFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { convertDocument } from './convert.mjs';

const GOOGLE_DOC = 'application/vnd.google-apps.document';
const FOLDER = 'application/vnd.google-apps.folder';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const slugify = (s) =>
  s.toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

const pad = (n) => String(n).padStart(2, '0');

/**
 * Pull a leading date off the front of a filename, in the forms people
 * actually type. Returns null if the front of the string isn't a date.
 */
function takeDate(s) {
  // 2026-04-10 / 2026_04_10 / 2026.04.10
  let m = /^(\d{4})[-_.](\d{1,2})[-_.](\d{1,2})(?=\D|$)/.exec(s);
  if (m) return { date: `${m[1]}-${pad(m[2])}-${pad(m[3])}`, rest: s.slice(m[0].length) };

  // 2026-04 — month only, treated as the first of that month
  m = /^(\d{4})[-_.](\d{1,2})(?=\D|$)/.exec(s);
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) {
    return { date: `${m[1]}-${pad(m[2])}-01`, rest: s.slice(m[0].length) };
  }

  // 4-10-2026 / 04/10/26 — US order, which is what Brad will type
  m = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2}|\d{4})(?=\D|$)/.exec(s);
  if (m) {
    const [mm, dd] = [Number(m[1]), Number(m[2])];
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const yyyy = m[3].length === 2 ? `20${m[3]}` : m[3];
      return { date: `${yyyy}-${pad(mm)}-${pad(dd)}`, rest: s.slice(m[0].length) };
    }
  }
  return null;
}

/**
 * Pull a full date off the end: "Straits of Hormuz 4.29.26". Only complete
 * dates count, so "Driving Gold in 2026" keeps its year.
 */
function takeTrailingDate(s) {
  const m = /^(.*?)[\s,(–—-]+(\d{4}[-.]\d{1,2}[-.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}[-\/.](?:\d{4}|\d{2}))\)?$/.exec(s);
  const d = m && takeDate(m[2]);
  return d && d.rest === '' ? { date: d.date, rest: m[1] } : null;
}

/** Pull a leading issue number. Handles "#22", "No. 22", "Issue 22", "22 -". */
function takeIssue(s) {
  let m = /^(?:#|no\.?\s*|issue\s*|vol\.?\s*)(\d{1,3})(?=\D|$)/i.exec(s);
  if (m) return { issue: Number(m[1]), rest: s.slice(m[0].length) };

  // A bare leading number, but only when it cannot be a year — otherwise
  // "2026 Outlook.docx" would file itself as issue 2026. The `$` matters:
  // "Legacy Builders 14.docx" is nothing but a number once the category is
  // stripped, and that is a perfectly normal way to name a back issue.
  m = /^(\d{1,3})(?=\s*[-–—:.]|\s|$)/.exec(s);
  if (m) {
    const n = Number(m[1]);
    if (n > 0 && n < 500) return { issue: n, rest: s.slice(m[0].length) };
  }
  return null;
}

const trimSeparators = (s) => s.replace(/^[\s\-–—_:.|]+/, '').replace(/[\s\-–—_:.|]+$/, '');

/**
 * Work out date, issue number and title from a filename.
 *
 * Deliberately forgiving, because the first real use of this is Brad dropping
 * ~18 back issues in at once and nobody is going to rename them all to one
 * canonical format first. Date and issue may appear in either order, in any of
 * the spellings above, and a leading copy of the category name is dropped so
 * "Legacy Builders #14 - Honest Money.docx" in Legacy Builders/ titles as
 * "Honest Money" rather than repeating the category.
 *
 * Anything it cannot identify stays in the title, which is the safe failure:
 * a slightly ugly headline is fixable, a wrong issue number is misleading.
 */
export function parseFilename(name, category = '') {
  let rest = name
    .replace(/\.(docx?|pdf)$/i, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Drop a leading repeat of the folder name, and the common abbreviation of it.
  const dropCategory = (s) => {
    for (const prefix of [category, category.replace(/[^A-Z]/g, '')].filter((p) => p && p.length > 1)) {
      const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(s)) return trimSeparators(s.replace(re, ''));
    }
    return s;
  };

  rest = dropCategory(rest);

  let date = null;
  let issue = null;

  // Either order, and either may be absent.
  for (let i = 0; i < 2; i += 1) {
    rest = trimSeparators(rest);
    if (date === null) {
      const d = takeDate(rest);
      if (d) { date = d.date; rest = d.rest; continue; }
    }
    if (issue === null) {
      const n = takeIssue(rest);
      if (n) { issue = n.issue; rest = n.rest; continue; }
    }
    break;
  }

  if (date === null) {
    const d = takeTrailingDate(rest);
    if (d) { date = d.date; rest = d.rest; }
  }

  // Again, because the category often sits AFTER the number rather than before
  // it — Brad names his files "49_Legacy Builders - Back to the Future.docx",
  // so stripping only at the start left every headline reading "Legacy
  // Builders ..." next to a badge already saying Legacy Builders.
  rest = dropCategory(trimSeparators(rest));

  return { date, issue, title: trimSeparators(rest) };
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
  'august', 'september', 'october', 'november', 'december'];

/**
 * The date printed at the top of a document: "August 14, 2026, #40". It has to
 * have a line to itself among the first few, so a date mentioned in the opening
 * sentence is never mistaken for the article's own.
 */
export function printedDate(html) {
  const lines = [...html.matchAll(/<(p|h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi)]
    .map((m) => m[2].replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean).slice(0, 6);
  for (const line of lines) {
    const m = /^([a-z]+)\.? (\d{1,2}),? (20\d{2})(?:\W*#\s*\d+)?\W*$/i.exec(line);
    const month = m && m[1].length >= 3 ? MONTHS.findIndex((x) => x.startsWith(m[1].toLowerCase())) + 1 : 0;
    if (month && m[2] >= 1 && m[2] <= 31) return `${m[3]}-${pad(month)}-${pad(m[2])}`;
  }
  return null;
}

const longDate = (iso) => new Date(`${iso}T12:00:00Z`)
  .toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

/**
 * Title and slug for every file, decided together so clashes are visible.
 *
 * Dates are stripped from titles, so "Market Update 4.1.26" and "Market Update
 * 5.1.26" want the same address and one would overwrite the other. Every file
 * in a clash gets its date in the slug, rather than just the later one, so the
 * result does not depend on the order Drive lists them in.
 */
export function planArticles(files) {
  const plan = files.map(({ file, category }) => {
    const { date: named, issue, title: parsed } = parseFilename(file.name, category);
    const date = named ?? ((file.modifiedTime ?? file.createdTime ?? '').slice(0, 10) || null);
    // A name that is only a number or a date leaves no title. Skipping the file
    // would silently drop an article, so name it after what is known.
    const title = parsed
      || (issue !== null ? `${category} #${issue}` : '')
      || (named ? `${category}, ${longDate(named)}` : '');
    return { file, category, issue, named, date, title, slug: slugify(title) };
  });
  const disambiguate = (suffix) => {
    const count = {};
    plan.forEach((p) => { count[p.slug] = (count[p.slug] ?? 0) + 1; });
    plan.forEach((p) => { if (p.slug && count[p.slug] > 1) p.slug = slugify(`${p.slug}-${suffix(p)}`); });
  };
  disambiguate((p) => p.date);
  disambiguate((p) => p.file.id.slice(-6));
  return plan;
}

function authorise() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set');
  const creds = JSON.parse(raw);
  return new google.auth.JWT({
    email: creds.client_email,
    key: creds.private_key,
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  });
}

const listChildren = async (drive, parentId, extra = '') => {
  const files = [];
  let pageToken;
  do {
    const res = await drive.files.list({
      q: `'${parentId}' in parents and trashed = false ${extra}`,
      fields: 'nextPageToken, files(id, name, mimeType, modifiedTime, createdTime)',
      pageSize: 200,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    files.push(...res.data.files);
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return files;
};

async function download(drive, file) {
  // Native Docs must be exported; uploaded files are downloaded as-is.
  const req = file.mimeType === GOOGLE_DOC
    ? drive.files.export({ fileId: file.id, mimeType: DOCX }, { responseType: 'arraybuffer' })
    : drive.files.get({ fileId: file.id, alt: 'media', supportsAllDrives: true }, { responseType: 'arraybuffer' });
  return Buffer.from((await req).data);
}

export async function syncDrive({ contentDir, imageDir, imagePublicPath, rootFolderId, drive }) {
  drive ??= google.drive({ version: 'v3', auth: authorise() }); // injectable for tests
  await mkdir(imageDir, { recursive: true });

  const top = await listChildren(drive, rootFolderId, `and mimeType = '${FOLDER}'`);
  const published = top.find((f) => f.name.toLowerCase() === 'published');
  if (!published) {
    throw new Error(`No "Published" folder inside the configured Drive folder (found: ${top.map(f => f.name).join(', ') || 'nothing'})`);
  }

  const categories = await listChildren(drive, published.id, `and mimeType = '${FOLDER}'`);
  const seen = [];
  const problems = [];

  // What each Drive file was published as last time, so a renamed file can
  // leave a redirect behind at its old address.
  const previous = new Map();
  for (const entry of await readdir(contentDir, { withFileTypes: true })) {
    const metaPath = path.join(contentDir, entry.name, 'article.json');
    if (!entry.isDirectory() || !existsSync(metaPath)) continue;
    try {
      const meta = JSON.parse(await readFile(metaPath, 'utf8'));
      if (meta.source === 'drive') previous.set(meta.driveFileId, meta);
    } catch { /* unreadable record: nothing to carry over */ }
  }

  const found = [];
  for (const category of categories) {
    const files = await listChildren(drive, category.id, `and mimeType != '${FOLDER}'`);
    found.push(...files.map((file) => ({ file, category: category.name })));
  }

  const kept = new Set();
  for (const { file, category: categoryName, issue, named, date, title, slug } of planArticles(found)) {
    const category = { name: categoryName };
    const before = previous.get(file.id);
    const kind = file.mimeType === GOOGLE_DOC || file.mimeType === DOCX ? 'docx'
      : file.mimeType === 'application/pdf' ? 'pdf'
      : null;

    if (!kind) {
      problems.push(`Skipped "${file.name}" in ${category.name}: unsupported type (${file.mimeType})`);
      continue;
    }
    if (!slug) { problems.push(`Skipped "${file.name}": could not derive a title`); continue; }

    const dir = path.join(contentDir, slug);

    let converted;
    try {
      const buffer = await download(drive, file);
      converted = await convertDocument(buffer, kind, { slug, imageDir, imagePublicPath });
    } catch (err) {
      problems.push(`Failed to convert "${file.name}": ${err.message}`);
      // Still in Drive, so a failed download must not unpublish it.
      if (before) kept.add(before.slug);
      continue;
    }
    await mkdir(dir, { recursive: true });

    // The listing teaser is the first paragraph with actual prose in it.
    // Not simply the first <p>: these documents open with a masthead line
    // ("Legacy Builders") and often a byline, so taking paragraph one gave
    // every article on the site the same two-word summary.
    const paragraphs = [...converted.html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    const teaser = paragraphs.find(
      (t) => t.length > 80 && !/^By\s/i.test(t) && t.toLowerCase() !== category.name.toLowerCase(),
    );
    const summary = (teaser ?? paragraphs.find((t) => t.length > 0) ?? '').slice(0, 320);

    const record = {
      slug,
      title,
      category: category.name,
      issue,
      // Drive's modified time is only when the file was last saved, which was
      // up to a month from the date on the article itself.
      date: named ?? printedDate(converted.html) ?? date,
      author: category.name === "Jay's Articles" ? 'Jay Hinkel' : 'Brad Skiles',
      summary,
      tracking: /Tracking #(\d+)/.exec(converted.html)?.[1] ?? null,
      status: 'published',
      featured: false,
      source: 'drive',
      driveFileId: file.id,
      aliases: [...new Set([...(before?.aliases ?? []), before?.slug])].filter((x) => x && x !== slug),
      driveModified: file.modifiedTime,
      needsReview: converted.needsReview,
      warnings: converted.warnings,
      images: converted.images,
    };

    await writeFile(path.join(dir, 'article.json'), JSON.stringify(record, null, 2) + '\n', 'utf8');
    await writeFile(path.join(dir, 'body.html'), converted.html.trim() + '\n', 'utf8');

    seen.push(record);
    const flag = converted.needsReview ? ' [NEEDS REVIEW]' : '';
    console.log(`  drive  ${category.name.padEnd(16)} ${title.slice(0, 48).padEnd(48)} ${converted.images} img${flag}`);
    converted.warnings.forEach((w) => console.log(`         ! ${w}`));
  }

  // ---- retire articles that are no longer in Drive ----
  // Without this, unpublishing is impossible: deleting a file in Drive (or moving
  // it back to Drafts) leaves the last synced copy in content/, so it keeps
  // building into the site forever. Only articles this sync owns are considered
  // — the seeded ones migrated out of the old hardcoded HTML have no
  // `source: 'drive'` and must survive.
  const live = new Set([...seen.map((a) => a.slug), ...kept]);
  const removed = [];
  for (const entry of await readdir(contentDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || live.has(entry.name)) continue;
    const metaPath = path.join(contentDir, entry.name, 'article.json');
    if (!existsSync(metaPath)) continue;
    let meta;
    try { meta = JSON.parse(await readFile(metaPath, 'utf8')); } catch { continue; }
    if (meta.source !== 'drive') continue;
    await rm(path.join(contentDir, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }
  removed.forEach((slug) => console.log(`  retired  ${slug} (no longer in Drive/Published)`));

  // A retired or renamed article leaves its pictures behind. Keep only images an
  // article still uses, judged by the markup: matching on "<slug>-" fails when
  // the new slug is a prefix of the old one, as it is when a date is dropped.
  let bodies = '';
  for (const entry of await readdir(contentDir)) {
    const bodyPath = path.join(contentDir, entry, 'body.html');
    if (existsSync(bodyPath)) bodies += await readFile(bodyPath, 'utf8');
  }
  const orphans = [];
  for (const file of await readdir(imageDir)) {
    if (!bodies.includes(`/${file.replace(/-thumb(\.[a-z0-9]+)$/i, '$1')}`)) {
      await rm(path.join(imageDir, file), { force: true });
      orphans.push(file);
    }
  }
  if (orphans.length) console.log(`  removed ${orphans.length} orphaned image(s)`);

  problems.forEach((p) => console.warn(`  ! ${p}`));
  return { synced: seen, removed, orphans, problems };
}
