-- Boards are created on first visit and removed after a day without use.
CREATE TABLE boards(id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, touched_at INTEGER NOT NULL);
CREATE INDEX boards_touched ON boards(touched_at);
CREATE TABLE tasks(board TEXT NOT NULL, id INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('backlog','doing','review','done')), rank REAL NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(board, id));
CREATE TABLE activity(id INTEGER PRIMARY KEY AUTOINCREMENT, board TEXT NOT NULL, actor TEXT NOT NULL, verb TEXT NOT NULL, title TEXT, detail TEXT, task_id INTEGER, at INTEGER NOT NULL);
CREATE INDEX activity_board ON activity(board, id);
CREATE TABLE seed_tasks(id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL, rank REAL NOT NULL, updated_by TEXT NOT NULL);
INSERT INTO seed_tasks VALUES
  (1,'Drag me to Done','backlog',1024,'ava'),
  (2,'Open this board on your phone','backlog',2048,'ben'),
  (3,'Edit a row with SQL','backlog',3072,'ava'),
  (4,'Write the access rules','doing',1024,'ben'),
  (5,'Add a table to sync.config.ts','doing',2048,'ava'),
  (6,'Try it with PostgreSQL','review',1024,'ben'),
  (7,'npx @liverow/cli@alpha init','done',1024,'ava'),
  (8,'Star the repo if it worked','done',2048,'ben');
