#!/usr/bin/env node
// note.com の公開記事を notes/content へ転載する。
// - 無料で全文が読める記事だけを対象にする（有料・限定記事は取り込まない）。
// - 画像は note の配信元から取得してリポジトリ内へ保存する（ホットリンクしない）。
// - 取り込んだ記事は frontmatter の note_key で管理し、note 側が更新されたら上書きする。
//   サイト側で手を入れた記事は frontmatter に `sync: false` を書けば以後上書きしない。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import matter from 'gray-matter';
import TurndownService from 'turndown';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const contentDir = path.join(repoRoot, 'notes', 'content');
const imageRoot = path.join(repoRoot, 'assets', 'images', 'notes', 'note');
const configPath = path.join(repoRoot, 'notes', 'note-sync.json');
const USER_AGENT = 'synomare.com note-sync (+https://synomare.com/)';
// 変換規則を変えたら上げる。既に取り込んだ記事も次の同期で作り直す。
export const CONVERTER_VERSION = 2;
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif']);

// ---------- 純粋関数（テスト対象） ----------

export function jstParts(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) throw new Error(`公開日時を解釈できません: ${isoString}`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(date).map(part => [part.type, part.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    slug: `${parts.year}${parts.month}${parts.day}-${parts.hour}${parts.minute}${parts.second}`
  };
}

export function isImportable(note) {
  return note && note.type === 'TextNote' && note.can_read === true && !note.is_limited
    && Number(note.price || 0) === 0 && typeof note.body === 'string' && note.body.trim() !== '';
}

export function cleanImageUrl(url) {
  const parsed = new URL(url);
  // st-note の画像はクエリでリサイズされるので、原寸を取るためにクエリを外す。
  if (parsed.hostname.endsWith('st-note.com')) parsed.search = '';
  return parsed.toString();
}

export function imageExtension(url) {
  const extension = path.extname(new URL(url).pathname).toLowerCase();
  return IMAGE_EXTENSIONS.has(extension) ? (extension === '.jpeg' ? '.jpg' : extension) : '.jpg';
}

function escapeMarkdownLinkText(value) {
  return String(value).replace(/[\[\]\\]/g, '\\$&').replace(/\s+/g, ' ').trim();
}

function escapeImageTitle(value) {
  return String(value).replace(/"/g, '\\"').replace(/\s+/g, ' ').trim();
}

function createTurndown(resolveImage) {
  const isEmbed = node => node.nodeName === 'FIGURE' && node.getAttribute('embedded-service');
  const embedMarkdown = node => {
    const href = node.getAttribute('data-src') || node.querySelector('a')?.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(href)) return '\n\n';
    const label = node.querySelector('strong')?.textContent?.trim();
    return `\n\n${label ? `[${escapeMarkdownLinkText(label)}](${href})` : `<${href}>`}\n\n`;
  };
  const service = new TurndownService({
    headingStyle: 'atx', hr: '---', bulletListMarker: '-', codeBlockStyle: 'fenced', emDelimiter: '*', br: '  ',
    // note 記事の埋め込みは中身が空白だけなので、Turndown は「空の要素」として別に扱う。生成時に渡す必要がある。
    blankReplacement: (_content, node) => (isEmbed(node) ? embedMarkdown(node) : node.isBlock ? '\n\n' : '')
  });

  // Turndown は後から登録した規則を優先する。一般的な規則を先に、個別の規則を後に置く。
  // 引用だけを包む figure は中身だけ残し、空の figcaption を捨てる。
  service.addRule('plainFigure', {
    filter: node => node.nodeName === 'FIGURE',
    replacement: content => `\n\n${content.trim()}\n\n`
  });
  service.addRule('figcaption', {
    filter: 'figcaption',
    replacement: content => (content.trim() ? `\n\n${content.trim()}\n\n` : '')
  });

  // note は <li><p>…</p></li> と書くため、そのままだと項目ごとに空行が入る。
  // 項目内の空行を詰め、記号の幅だけ字下げする。
  service.addRule('tightListItem', {
    filter: 'li',
    replacement: (content, node, options) => {
      let prefix = `${options.bulletListMarker} `;
      const parent = node.parentNode;
      if (parent.nodeName === 'OL') {
        const start = Number(parent.getAttribute('start')) || 1;
        prefix = `${start + Array.prototype.indexOf.call(parent.children, node)}. `;
      }
      const body = content.replace(/^\n+/, '').replace(/\n+$/, '').replace(/\n[ \t]*\n+/g, '\n')
        .replace(/\n/g, `\n${' '.repeat(prefix.length)}`);
      return `${prefix}${body}${node.nextSibling ? '\n' : ''}`;
    }
  });

  // note の埋め込み（note記事・外部記事・YouTube等）はリンク1行にする。
  // YouTube と X はサイト側の生成処理が埋め込みに戻す。
  service.addRule('noteEmbed', { filter: isEmbed, replacement: (_content, node) => embedMarkdown(node) });

  // 画像つき figure は、キャプションを Markdown 画像の title に入れる（サイトは title を figcaption にする）。
  service.addRule('noteImageFigure', {
    filter: node => node.nodeName === 'FIGURE' && node.querySelector('img'),
    replacement: (_content, node) => {
      const img = node.querySelector('img'); const src = img.getAttribute('src') || '';
      if (!src) return '\n\n';
      const local = resolveImage(src);
      const alt = escapeMarkdownLinkText(img.getAttribute('alt') || '');
      const caption = node.querySelector('figcaption')?.textContent?.trim() || '';
      return `\n\n![${alt}](${local}${caption ? ` "${escapeImageTitle(caption)}"` : ''})\n\n`;
    }
  });

  // figure の外に単独で置かれた画像。
  service.addRule('looseImage', {
    filter: 'img',
    replacement: (_content, node) => {
      const src = node.getAttribute('src') || '';
      return src ? `![${escapeMarkdownLinkText(node.getAttribute('alt') || '')}](${resolveImage(src)})` : '';
    }
  });
  return service;
}

// note の本文 HTML を Markdown に変換する。images には取得すべき画像を返す。
export function convertNoteBody(html, { key, eyecatch } = {}) {
  const images = []; const byUrl = new Map();
  const resolveImage = src => {
    const remote = cleanImageUrl(new URL(src, 'https://note.com/').toString());
    if (!byUrl.has(remote)) {
      const filename = `${String(images.length + 1).padStart(2, '0')}${imageExtension(remote)}`;
      const publicPath = `/assets/images/notes/note/${key}/${filename}`;
      images.push({ remote, filename, publicPath }); byUrl.set(remote, publicPath);
    }
    return byUrl.get(remote);
  };
  const parts = [];
  if (eyecatch) parts.push(`![](${resolveImage(eyecatch)})`);
  const body = createTurndown(resolveImage).turndown(String(html || ''));
  parts.push(body);
  const markdown = parts.join('\n\n').replace(/[ \t]+\n\n/g, '\n\n').replace(/\n{3,}/g, '\n\n').trim();
  return { markdown, images };
}

export function noteToPost(note) {
  const key = String(note.key || '');
  if (!/^n[0-9a-f]{6,}$/.test(key)) throw new Error(`note の記事キーが想定外です: ${key}`);
  const { date, slug } = jstParts(note.publish_at);
  const { markdown, images } = convertNoteBody(note.body, { key, eyecatch: note.eyecatch });
  const tags = [...new Set((note.hashtag_notes || [])
    .map(item => item?.hashtag?.name).filter(Boolean)
    .map(name => String(name).replace(/^#/, '').trim()).filter(Boolean))].slice(0, 20);
  const sourceUrl = note.note_url || `https://note.com/${note.user?.urlname || 'synomare'}/n/${key}`;
  const hash = createHash('sha256').update(JSON.stringify([CONVERTER_VERSION, note.name, note.publish_at, note.body, note.eyecatch, tags])).digest('hex').slice(0, 16);
  const data = {
    post_type: 'text', title: String(note.name || '').trim() || '無題', date,
    ...(tags.length ? { tags } : {}),
    aliases: [], card_size: 'auto', draft: false,
    source: 'note', source_url: sourceUrl, note_key: key, note_hash: hash
  };
  return { slug, data, markdown, images, hash };
}

// ---------- 入出力 ----------

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchJson(url, fetchImpl) {
  const response = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
  if (!response.ok) throw new Error(`${url} の取得に失敗しました (HTTP ${response.status})`);
  return (await response.json()).data;
}

async function listNotes(creator, fetchImpl, delay) {
  const items = [];
  for (let page = 1; page <= 50; page += 1) {
    const data = await fetchJson(`https://note.com/api/v2/creators/${encodeURIComponent(creator)}/contents?kind=note&page=${page}`, fetchImpl);
    items.push(...(data.contents || []));
    if (data.isLastPage) return items;
    await sleep(delay);
  }
  throw new Error('記事一覧のページ数が上限を超えました。');
}

async function readExisting() {
  const byKey = new Map(); const titles = new Map(); const slugs = new Set();
  for (const file of (await fs.readdir(contentDir)).filter(name => name.endsWith('.md'))) {
    const source = await fs.readFile(path.join(contentDir, file), 'utf8'); const { data } = matter(source);
    const slug = path.basename(file, '.md'); slugs.add(slug);
    if (data.note_key) byKey.set(String(data.note_key), { slug, data });
    else if (typeof data.title === 'string') titles.set(data.title.trim(), slug);
  }
  return { byKey, titles, slugs };
}

async function downloadImage(image, key, fetchImpl) {
  const dir = path.join(imageRoot, key); const target = path.join(dir, image.filename);
  try { await fs.access(target); return false; } catch { /* 未取得 */ }
  const response = await fetchImpl(image.remote, { headers: { 'User-Agent': USER_AGENT } });
  if (!response.ok) throw new Error(`画像の取得に失敗しました (HTTP ${response.status}): ${image.remote}`);
  const type = response.headers.get('content-type') || '';
  if (!type.startsWith('image/')) throw new Error(`画像ではない応答を受け取りました (${type}): ${image.remote}`);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(target, Buffer.from(await response.arrayBuffer()));
  return true;
}

export async function syncNote({ creator, since = '', dryRun = false, delay = 600, fetchImpl = fetch, log = console.log } = {}) {
  const existing = await readExisting();
  const items = await listNotes(creator, fetchImpl, delay);
  const report = { created: [], updated: [], unchanged: 0, skipped: [] };
  for (const item of items) {
    if (since && jstParts(item.publishAt).date < since) { report.skipped.push(`${item.key}: ${since} より前`); continue; }
    if (Number(item.price || 0) > 0 || item.isLimited) { report.skipped.push(`${item.key}: 有料・限定記事`); continue; }
    const known = existing.byKey.get(item.key);
    if (known?.data.sync === false) { report.skipped.push(`${item.key}: sync: false`); continue; }
    await sleep(delay);
    const note = await fetchJson(`https://note.com/api/v3/notes/${item.key}`, fetchImpl);
    if (!isImportable(note)) { report.skipped.push(`${item.key}: 全文が無料公開されていない`); continue; }
    const post = noteToPost(note);
    if (known && known.data.note_hash === post.hash) { report.unchanged += 1; continue; }
    const slug = known?.slug || post.slug;
    if (!known) {
      if (existing.titles.has(post.data.title)) { report.skipped.push(`${item.key}: 同じ題の記事がすでにある（${existing.titles.get(post.data.title)}）`); continue; }
      if (existing.slugs.has(slug)) { report.skipped.push(`${item.key}: slug ${slug} が既存記事と重なる`); continue; }
    }
    if (!dryRun) {
      for (const image of post.images) { if (await downloadImage(image, item.key, fetchImpl)) await sleep(Math.min(delay, 300)); }
      const target = path.join(contentDir, `${slug}.md`);
      await fs.writeFile(target, matter.stringify(`\n${post.markdown}\n`, post.data), 'utf8');
    }
    (known ? report.updated : report.created).push(`${slug} ${post.data.title}`);
  }
  log(`note 同期${dryRun ? '（dry run）' : ''}: 新規 ${report.created.length} / 更新 ${report.updated.length} / 変更なし ${report.unchanged} / 対象外 ${report.skipped.length}`);
  for (const line of report.created) log(`  + ${line}`);
  for (const line of report.updated) log(`  ~ ${line}`);
  for (const line of report.skipped) log(`  - ${line}`);
  return report;
}

async function main() {
  const args = new Map(process.argv.slice(2).map(arg => { const [k, ...v] = arg.replace(/^--/, '').split('='); return [k, v.join('=') || true]; }));
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  if (config.enabled === false && !args.has('force')) { console.log('note 同期は無効です（notes/note-sync.json の enabled）。'); return; }
  await syncNote({
    creator: String(args.get('creator') || config.creator),
    since: String(args.get('since') || config.since || ''),
    dryRun: args.has('dry-run')
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => { console.error(`\nError: ${error.message}\n`); process.exit(1); });
}
