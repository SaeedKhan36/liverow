CREATE TABLE IF NOT EXISTS _sync_topic(topic TEXT PRIMARY KEY, version INTEGER NOT NULL, acked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS _sync_log(id INTEGER PRIMARY KEY, topic TEXT NOT NULL, version INTEGER NOT NULL, table_name TEXT NOT NULL, row_id TEXT NOT NULL, op TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE IF NOT EXISTS _sync_mutation(user_id TEXT NOT NULL, mutation_id TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(user_id, mutation_id));
CREATE TABLE IF NOT EXISTS _sync_guard(ok INTEGER NOT NULL CHECK(ok=1));
CREATE TABLE IF NOT EXISTS _sync_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch TEXT NOT NULL, schema_version INTEGER NOT NULL);
INSERT OR IGNORE INTO _sync_meta VALUES(1,lower(hex(randomblob(16))),1);
CREATE TABLE IF NOT EXISTS _sync_pending(table_name TEXT NOT NULL, topic TEXT NOT NULL, PRIMARY KEY(table_name,topic));
CREATE TRIGGER "_sync_BEFORE_INSERT_videos" BEFORE INSERT ON "videos" BEGIN
DELETE FROM _sync_pending WHERE table_name='videos';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'videos', topic FROM (SELECT 'course' || ':' || CASE WHEN prior."course_id" IS NOT NULL THEN hex(CAST(prior."course_id" AS BLOB)) END AS topic FROM "videos" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_videos" AFTER INSERT ON "videos" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='videos') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'videos',json_array(NEW."id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='videos') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='videos';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_videos" AFTER UPDATE ON "videos" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'videos',json_array(NEW."id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='videos';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_videos" AFTER DELETE ON "videos" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'videos',json_array(OLD."id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);

END;
