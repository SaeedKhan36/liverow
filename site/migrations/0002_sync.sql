CREATE TABLE IF NOT EXISTS _sync_topic(topic TEXT PRIMARY KEY, version INTEGER NOT NULL, acked INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS _sync_topic_pending ON _sync_topic(topic) WHERE version>acked;
CREATE TABLE IF NOT EXISTS _sync_log(id INTEGER PRIMARY KEY, topic TEXT NOT NULL, version INTEGER NOT NULL, table_name TEXT NOT NULL, row_id TEXT NOT NULL, op TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE IF NOT EXISTS _sync_mutation(user_id TEXT NOT NULL, mutation_id TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(user_id, mutation_id));
CREATE TABLE IF NOT EXISTS _sync_guard(ok INTEGER NOT NULL CHECK(ok=1));
CREATE TABLE IF NOT EXISTS _sync_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch TEXT NOT NULL, schema_version INTEGER NOT NULL);
INSERT OR IGNORE INTO _sync_meta VALUES(1,lower(hex(randomblob(16))),1);
CREATE TABLE IF NOT EXISTS _sync_pending(table_name TEXT NOT NULL, topic TEXT NOT NULL, PRIMARY KEY(table_name,topic));
CREATE TRIGGER "_sync_BEFORE_INSERT_tasks" BEFORE INSERT ON "tasks" BEGIN
DELETE FROM _sync_pending WHERE table_name='tasks';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'tasks', topic FROM (SELECT 'board' || ':' || CASE WHEN prior."board" IS NOT NULL THEN hex(CAST(prior."board" AS BLOB)) END AS topic FROM "tasks" AS prior WHERE prior."board"=NEW."board" AND prior."id"=NEW."id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_tasks" AFTER INSERT ON "tasks" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN NEW."board" IS NOT NULL THEN hex(CAST(NEW."board" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='tasks') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'tasks',json_array(NEW."board",NEW."id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN NEW."board" IS NOT NULL THEN hex(CAST(NEW."board" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='tasks') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='tasks';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_tasks" AFTER UPDATE ON "tasks" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN NEW."board" IS NOT NULL THEN hex(CAST(NEW."board" AS BLOB)) END AS topic UNION SELECT 'board' || ':' || CASE WHEN OLD."board" IS NOT NULL THEN hex(CAST(OLD."board" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'tasks',json_array(NEW."board",NEW."id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN NEW."board" IS NOT NULL THEN hex(CAST(NEW."board" AS BLOB)) END AS topic UNION SELECT 'board' || ':' || CASE WHEN OLD."board" IS NOT NULL THEN hex(CAST(OLD."board" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='tasks';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_tasks" AFTER DELETE ON "tasks" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN OLD."board" IS NOT NULL THEN hex(CAST(OLD."board" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'tasks',json_array(OLD."board",OLD."id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN OLD."board" IS NOT NULL THEN hex(CAST(OLD."board" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);

END;
CREATE TRIGGER "_sync_BEFORE_INSERT_activity" BEFORE INSERT ON "activity" BEGIN
DELETE FROM _sync_pending WHERE table_name='activity';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'activity', topic FROM (SELECT 'board' || ':' || CASE WHEN prior."board" IS NOT NULL THEN hex(CAST(prior."board" AS BLOB)) END AS topic FROM "activity" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_activity" AFTER INSERT ON "activity" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN NEW."board" IS NOT NULL THEN hex(CAST(NEW."board" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='activity') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'activity',json_array(NEW."id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN NEW."board" IS NOT NULL THEN hex(CAST(NEW."board" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='activity') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='activity';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_activity" AFTER UPDATE ON "activity" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN NEW."board" IS NOT NULL THEN hex(CAST(NEW."board" AS BLOB)) END AS topic UNION SELECT 'board' || ':' || CASE WHEN OLD."board" IS NOT NULL THEN hex(CAST(OLD."board" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'activity',json_array(NEW."id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN NEW."board" IS NOT NULL THEN hex(CAST(NEW."board" AS BLOB)) END AS topic UNION SELECT 'board' || ':' || CASE WHEN OLD."board" IS NOT NULL THEN hex(CAST(OLD."board" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='activity';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_activity" AFTER DELETE ON "activity" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN OLD."board" IS NOT NULL THEN hex(CAST(OLD."board" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'activity',json_array(OLD."id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'board' || ':' || CASE WHEN OLD."board" IS NOT NULL THEN hex(CAST(OLD."board" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);

END;
