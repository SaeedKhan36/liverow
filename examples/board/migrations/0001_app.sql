CREATE TABLE tasks(id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('backlog','doing','review','done')), rank REAL NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE activity(id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, verb TEXT NOT NULL, title TEXT, detail TEXT, task_id INTEGER, at INTEGER NOT NULL);
CREATE TABLE seed_tasks(id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL, rank REAL NOT NULL, updated_by TEXT NOT NULL);
INSERT INTO seed_tasks VALUES
  (1,'Write the launch thread','backlog',1024,'ava'),
  (2,'Record the two-tab demo','backlog',2048,'ben'),
  (3,'Pricing page copy','backlog',3072,'ava'),
  (4,'PostgreSQL setup guide','doing',1024,'ben'),
  (5,'Load test with 5,000 viewers','doing',2048,'ava'),
  (6,'Security review fixes','review',1024,'ben'),
  (7,'Four-hour soak test','done',1024,'ava'),
  (8,'Auth0 and Clerk examples','done',2048,'ben');
INSERT INTO tasks SELECT id,title,status,rank,updated_by,unixepoch()*1000 FROM seed_tasks;
