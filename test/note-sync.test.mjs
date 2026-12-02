import test from 'node:test';
import assert from 'node:assert/strict';
import { convertNoteBody, noteToPost, isImportable, jstParts, cleanImageUrl } from '../scripts/sync-note.mjs';

const baseNote = {
  key: 'nabc123def456', type: 'TextNote', name: '題', price: 0, can_read: true, is_limited: false,
  publish_at: '2026-09-29T22:49:43+09:00', note_url: 'https://note.com/synomare/n/nabc123def456',
  eyecatch: null, hashtag_notes: [{ hashtag: { name: '#日記' } }, { hashtag: { name: '#詩' } }],
  body: '<p name="a" id="a">一行目<br>二行目</p>'
};

test('note の公開日時を JST の日付と時刻 slug に変換する', () => {
  assert.deepEqual(jstParts('2026-09-29T22:49:43+09:00'), { date: '2026-09-29', slug: '20260929-224943' });
  assert.deepEqual(jstParts('2026-09-29T15:30:00Z'), { date: '2026-09-30', slug: '20260930-003000' });
});

test('無料で全文が読める記事だけを取り込み対象にする', () => {
  assert.equal(isImportable(baseNote), true);
  assert.equal(isImportable({ ...baseNote, price: 300 }), false);
  assert.equal(isImportable({ ...baseNote, is_limited: true }), false);
  assert.equal(isImportable({ ...baseNote, can_read: false }), false);
  assert.equal(isImportable({ ...baseNote, body: '' }), false);
});

test('画像 figure はキャプション付きの Markdown 画像になり、ローカルパスへ置き換わる', () => {
  const { markdown, images } = convertNoteBody(
    '<figure name="f" data-align="center"><img src="https://assets.st-note.com/img/1-abc.jpg?width=800" width="620" height="826"><figcaption>人形の "妹"</figcaption></figure>',
    { key: 'nabc123def456' }
  );
  assert.equal(markdown, '![](/assets/images/notes/note/nabc123def456/01.jpg "人形の \\"妹\\"")');
  assert.deepEqual(images, [{ remote: 'https://assets.st-note.com/img/1-abc.jpg', filename: '01.jpg', publicPath: '/assets/images/notes/note/nabc123def456/01.jpg' }]);
});

test('見出し画像を本文の先頭に置き、同じ画像は一度だけ取得する', () => {
  const eyecatch = 'https://assets.st-note.com/production/uploads/images/1/a.png?fit=bounds&width=1280';
  const { markdown, images } = convertNoteBody(`<p>本文</p><figure><img src="${eyecatch}"></figure>`, { key: 'nabc123def456', eyecatch });
  assert.match(markdown, /^!\[\]\(\/assets\/images\/notes\/note\/nabc123def456\/01\.png\)/);
  assert.equal(images.length, 1);
});

test('引用だけの figure は引用として残し、空のキャプションを捨てる', () => {
  const { markdown } = convertNoteBody('<figure><blockquote><p>遠い旅</p></blockquote><figcaption></figcaption></figure>', { key: 'nabc123def456' });
  assert.equal(markdown, '> 遠い旅');
});

test('note・外部記事の埋め込みはリンク1行にする', () => {
  const external = '<figure embedded-service="external-article" data-src="https://synomare.com/yugun/"><a href="https://synomare.com/yugun/"><strong>嶼群 — synomare</strong><em>説明</em></a></figure>';
  assert.equal(convertNoteBody(external, { key: 'nabc123def456' }).markdown, '[嶼群 — synomare](https://synomare.com/yugun/)');
  const noteEmbed = '<figure embedded-service="note" data-src="https://note.com/anon_press/n/n642016f28642">\n  \n</figure>';
  assert.equal(convertNoteBody(noteEmbed, { key: 'nabc123def456' }).markdown, '<https://note.com/anon_press/n/n642016f28642>');
});

test('<li><p> のリストは項目間に空行を入れずに詰める', () => {
  const { markdown } = convertNoteBody('<ol><li><p>視線誘導</p></li><li><p>分節化</p></li></ol><ul><li><p>a</p><ul><li><p>b</p></li></ul></li></ul>', { key: 'nabc123def456' });
  assert.equal(markdown, '1. 視線誘導\n2. 分節化\n\n- a\n  - b');
});

test('note の記事を frontmatter 付きの投稿データにする', () => {
  const post = noteToPost(baseNote);
  assert.equal(post.slug, '20260929-224943');
  assert.equal(post.markdown, '一行目  \n二行目');
  assert.deepEqual(post.data.tags, ['日記', '詩']);
  assert.equal(post.data.source, 'note');
  assert.equal(post.data.source_url, 'https://note.com/synomare/n/nabc123def456');
  assert.equal(post.data.note_key, 'nabc123def456');
  assert.match(post.data.note_hash, /^[0-9a-f]{16}$/);
  assert.notEqual(noteToPost({ ...baseNote, body: '<p>改稿</p>' }).hash, post.hash);
  assert.throws(() => noteToPost({ ...baseNote, key: '../x' }), /記事キー/);
});

test('st-note 以外の画像URLはクエリを残す', () => {
  assert.equal(cleanImageUrl('https://example.com/a.jpg?sig=1'), 'https://example.com/a.jpg?sig=1');
});
