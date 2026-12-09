-- 掲示板の本文検索を軽くする全文索引(FTS5 trigram)。
-- 3文字以上の検索は board_fts で一致したレスだけを読む(従来は検索1回で全レス約1.2万行を走査)。
-- board_posts への追加・本文の変更・削除はトリガーで自動反映する。
-- 注意: 仮想表があると `wrangler d1 export` が使えない(Time Travel での復元は可)。
CREATE VIRTUAL TABLE IF NOT EXISTS board_fts USING fts5(body, thread_id UNINDEXED, tokenize='trigram');
INSERT INTO board_fts(rowid, body, thread_id) SELECT id, body, thread_id FROM board_posts WHERE body <> '';
CREATE TRIGGER IF NOT EXISTS board_fts_ai AFTER INSERT ON board_posts BEGIN
  INSERT INTO board_fts(rowid, body, thread_id) VALUES (new.id, new.body, new.thread_id);
END;
CREATE TRIGGER IF NOT EXISTS board_fts_au AFTER UPDATE OF body ON board_posts BEGIN
  DELETE FROM board_fts WHERE rowid = old.id;
  INSERT INTO board_fts(rowid, body, thread_id) VALUES (new.id, new.body, new.thread_id);
END;
CREATE TRIGGER IF NOT EXISTS board_fts_ad AFTER DELETE ON board_posts BEGIN
  DELETE FROM board_fts WHERE rowid = old.id;
END;
