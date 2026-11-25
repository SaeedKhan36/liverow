CREATE TABLE IF NOT EXISTS _sync_topic(topic TEXT PRIMARY KEY, version INTEGER NOT NULL, acked INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS _sync_topic_pending ON _sync_topic(topic) WHERE version>acked;
CREATE TABLE IF NOT EXISTS _sync_log(id INTEGER PRIMARY KEY, topic TEXT NOT NULL, version INTEGER NOT NULL, table_name TEXT NOT NULL, row_id TEXT NOT NULL, op TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE IF NOT EXISTS _sync_mutation(user_id TEXT NOT NULL, mutation_id TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(user_id, mutation_id));
CREATE TABLE IF NOT EXISTS _sync_guard(ok INTEGER NOT NULL CHECK(ok=1));
CREATE TABLE IF NOT EXISTS _sync_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch TEXT NOT NULL, schema_version INTEGER NOT NULL);
INSERT OR IGNORE INTO _sync_meta VALUES(1,lower(hex(randomblob(16))),1);
CREATE TABLE IF NOT EXISTS _sync_pending(table_name TEXT NOT NULL, topic TEXT NOT NULL, PRIMARY KEY(table_name,topic));
CREATE TRIGGER "_sync_BEFORE_INSERT_messages" BEFORE INSERT ON "messages" BEGIN
DELETE FROM _sync_pending WHERE table_name='messages';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'messages', topic FROM (SELECT 'channel' || ':' || CASE WHEN prior."channel" IS NOT NULL THEN hex(CAST(prior."channel" AS BLOB)) END AS topic FROM "messages" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_messages" AFTER INSERT ON "messages" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN NEW."channel" IS NOT NULL THEN hex(CAST(NEW."channel" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='messages') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'messages',json_array(NEW."id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN NEW."channel" IS NOT NULL THEN hex(CAST(NEW."channel" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='messages') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='messages';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_messages" AFTER UPDATE ON "messages" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN NEW."channel" IS NOT NULL THEN hex(CAST(NEW."channel" AS BLOB)) END AS topic UNION SELECT 'channel' || ':' || CASE WHEN OLD."channel" IS NOT NULL THEN hex(CAST(OLD."channel" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'messages',json_array(NEW."id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN NEW."channel" IS NOT NULL THEN hex(CAST(NEW."channel" AS BLOB)) END AS topic UNION SELECT 'channel' || ':' || CASE WHEN OLD."channel" IS NOT NULL THEN hex(CAST(OLD."channel" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='messages';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_messages" AFTER DELETE ON "messages" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN OLD."channel" IS NOT NULL THEN hex(CAST(OLD."channel" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'messages',json_array(OLD."id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN OLD."channel" IS NOT NULL THEN hex(CAST(OLD."channel" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);

END;
CREATE TRIGGER "_sync_BEFORE_INSERT_members" BEFORE INSERT ON "members" BEGIN
DELETE FROM _sync_pending WHERE table_name='members';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'members', topic FROM (SELECT 'channel' || ':' || CASE WHEN prior."channel" IS NOT NULL THEN hex(CAST(prior."channel" AS BLOB)) END AS topic FROM "members" AS prior WHERE prior."channel"=NEW."channel" AND prior."user"=NEW."user") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_members" AFTER INSERT ON "members" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN NEW."channel" IS NOT NULL THEN hex(CAST(NEW."channel" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='members') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'members',json_array(NEW."channel",NEW."user"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN NEW."channel" IS NOT NULL THEN hex(CAST(NEW."channel" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='members') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='members';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_members" AFTER UPDATE ON "members" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN NEW."channel" IS NOT NULL THEN hex(CAST(NEW."channel" AS BLOB)) END AS topic UNION SELECT 'channel' || ':' || CASE WHEN OLD."channel" IS NOT NULL THEN hex(CAST(OLD."channel" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'members',json_array(NEW."channel",NEW."user"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN NEW."channel" IS NOT NULL THEN hex(CAST(NEW."channel" AS BLOB)) END AS topic UNION SELECT 'channel' || ':' || CASE WHEN OLD."channel" IS NOT NULL THEN hex(CAST(OLD."channel" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='members';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_members" AFTER DELETE ON "members" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN OLD."channel" IS NOT NULL THEN hex(CAST(OLD."channel" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'members',json_array(OLD."channel",OLD."user"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'channel' || ':' || CASE WHEN OLD."channel" IS NOT NULL THEN hex(CAST(OLD."channel" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);

END;
