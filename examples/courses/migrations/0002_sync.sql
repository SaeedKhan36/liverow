CREATE TABLE IF NOT EXISTS _sync_topic(topic TEXT PRIMARY KEY, version INTEGER NOT NULL, acked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS _sync_log(id INTEGER PRIMARY KEY, topic TEXT NOT NULL, version INTEGER NOT NULL, table_name TEXT NOT NULL, row_id TEXT NOT NULL, op TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE IF NOT EXISTS _sync_mutation(user_id TEXT NOT NULL, mutation_id TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(user_id, mutation_id));
CREATE TABLE IF NOT EXISTS _sync_guard(ok INTEGER NOT NULL CHECK(ok=1));
CREATE TABLE IF NOT EXISTS _sync_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch TEXT NOT NULL, schema_version INTEGER NOT NULL);
INSERT OR IGNORE INTO _sync_meta VALUES(1,lower(hex(randomblob(16))),1);
CREATE TABLE IF NOT EXISTS _sync_pending(table_name TEXT NOT NULL, topic TEXT NOT NULL, PRIMARY KEY(table_name,topic));
CREATE TRIGGER "_sync_BEFORE_INSERT_courses" BEFORE INSERT ON "courses" BEGIN
DELETE FROM _sync_pending WHERE table_name='courses';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'courses', topic FROM (SELECT 'course' || ':' || CASE WHEN prior."id" IS NOT NULL THEN hex(CAST(prior."id" AS BLOB)) END AS topic FROM "courses" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'courses', topic FROM (SELECT 'catalog' AS topic FROM "courses" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_courses" AFTER INSERT ON "courses" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'catalog' AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='courses') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'courses',json_array(NEW."id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'catalog' AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='courses') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='courses';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_courses" AFTER UPDATE ON "courses" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'catalog' AS topic UNION SELECT 'course' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic UNION SELECT 'catalog' AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'courses',json_array(NEW."id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'catalog' AS topic UNION SELECT 'course' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic UNION SELECT 'catalog' AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='courses';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_courses" AFTER DELETE ON "courses" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic UNION SELECT 'catalog' AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'courses',json_array(OLD."id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic UNION SELECT 'catalog' AS topic) WHERE topic IS NOT NULL);

END;
CREATE TRIGGER "_sync_BEFORE_INSERT_lectures" BEFORE INSERT ON "lectures" BEGIN
DELETE FROM _sync_pending WHERE table_name='lectures';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'lectures', topic FROM (SELECT 'course' || ':' || CASE WHEN prior."course_id" IS NOT NULL THEN hex(CAST(prior."course_id" AS BLOB)) END AS topic FROM "lectures" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_lectures" AFTER INSERT ON "lectures" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='lectures') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'lectures',json_array(NEW."id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='lectures') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='lectures';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_lectures" AFTER UPDATE ON "lectures" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'lectures',json_array(NEW."id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='lectures';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_lectures" AFTER DELETE ON "lectures" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'lectures',json_array(OLD."id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);

END;
CREATE TRIGGER "_sync_BEFORE_INSERT_enrollments" BEFORE INSERT ON "enrollments" BEGIN
DELETE FROM _sync_pending WHERE table_name='enrollments';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'enrollments', topic FROM (SELECT 'course' || ':' || CASE WHEN prior."course_id" IS NOT NULL THEN hex(CAST(prior."course_id" AS BLOB)) END AS topic FROM "enrollments" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'enrollments', topic FROM (SELECT 'user' || ':' || CASE WHEN prior."user_id" IS NOT NULL THEN hex(CAST(prior."user_id" AS BLOB)) END AS topic FROM "enrollments" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_enrollments" AFTER INSERT ON "enrollments" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT 'user' || ':' || CASE WHEN NEW."user_id" IS NOT NULL THEN hex(CAST(NEW."user_id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='enrollments') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'enrollments',json_array(NEW."id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT 'user' || ':' || CASE WHEN NEW."user_id" IS NOT NULL THEN hex(CAST(NEW."user_id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='enrollments') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='enrollments';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_enrollments" AFTER UPDATE ON "enrollments" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT 'user' || ':' || CASE WHEN NEW."user_id" IS NOT NULL THEN hex(CAST(NEW."user_id" AS BLOB)) END AS topic UNION SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic UNION SELECT 'user' || ':' || CASE WHEN OLD."user_id" IS NOT NULL THEN hex(CAST(OLD."user_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'enrollments',json_array(NEW."id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN NEW."course_id" IS NOT NULL THEN hex(CAST(NEW."course_id" AS BLOB)) END AS topic UNION SELECT 'user' || ':' || CASE WHEN NEW."user_id" IS NOT NULL THEN hex(CAST(NEW."user_id" AS BLOB)) END AS topic UNION SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic UNION SELECT 'user' || ':' || CASE WHEN OLD."user_id" IS NOT NULL THEN hex(CAST(OLD."user_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='enrollments';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_enrollments" AFTER DELETE ON "enrollments" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic UNION SELECT 'user' || ':' || CASE WHEN OLD."user_id" IS NOT NULL THEN hex(CAST(OLD."user_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'enrollments',json_array(OLD."id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'course' || ':' || CASE WHEN OLD."course_id" IS NOT NULL THEN hex(CAST(OLD."course_id" AS BLOB)) END AS topic UNION SELECT 'user' || ':' || CASE WHEN OLD."user_id" IS NOT NULL THEN hex(CAST(OLD."user_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);

END;
