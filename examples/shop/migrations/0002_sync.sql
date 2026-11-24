CREATE TABLE IF NOT EXISTS _sync_topic(topic TEXT PRIMARY KEY, version INTEGER NOT NULL, acked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS _sync_log(id INTEGER PRIMARY KEY, topic TEXT NOT NULL, version INTEGER NOT NULL, table_name TEXT NOT NULL, row_id TEXT NOT NULL, op TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE IF NOT EXISTS _sync_mutation(user_id TEXT NOT NULL, mutation_id TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(user_id, mutation_id));
CREATE TABLE IF NOT EXISTS _sync_guard(ok INTEGER NOT NULL CHECK(ok=1));
CREATE TABLE IF NOT EXISTS _sync_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch TEXT NOT NULL, schema_version INTEGER NOT NULL);
INSERT OR IGNORE INTO _sync_meta VALUES(1,lower(hex(randomblob(16))),1);
CREATE TABLE IF NOT EXISTS _sync_pending(table_name TEXT NOT NULL, topic TEXT NOT NULL, PRIMARY KEY(table_name,topic));
CREATE TRIGGER "_sync_BEFORE_INSERT_products" BEFORE INSERT ON "products" BEGIN
DELETE FROM _sync_pending WHERE table_name='products';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'products', topic FROM (SELECT 'product' || ':' || CASE WHEN prior."id" IS NOT NULL THEN hex(CAST(prior."id" AS BLOB)) END AS topic FROM "products" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'products', topic FROM (SELECT 'inventory' AS topic FROM "products" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_products" AFTER INSERT ON "products" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'product' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'inventory' AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='products') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'products',json_array(NEW."id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'product' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'inventory' AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='products') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='products';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_products" AFTER UPDATE ON "products" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'product' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'inventory' AS topic UNION SELECT 'product' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic UNION SELECT 'inventory' AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'products',json_array(NEW."id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'product' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'inventory' AS topic UNION SELECT 'product' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic UNION SELECT 'inventory' AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='products';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_products" AFTER DELETE ON "products" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'product' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic UNION SELECT 'inventory' AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'products',json_array(OLD."id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'product' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic UNION SELECT 'inventory' AS topic) WHERE topic IS NOT NULL);

END;
CREATE TRIGGER "_sync_BEFORE_INSERT_orders" BEFORE INSERT ON "orders" BEGIN
DELETE FROM _sync_pending WHERE table_name='orders';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'orders', topic FROM (SELECT 'order' || ':' || CASE WHEN prior."id" IS NOT NULL THEN hex(CAST(prior."id" AS BLOB)) END AS topic FROM "orders" AS prior WHERE prior."id"=NEW."id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_orders" AFTER INSERT ON "orders" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='orders') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'orders',json_array(NEW."id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='orders') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='orders';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_orders" AFTER UPDATE ON "orders" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'order' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'orders',json_array(NEW."id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN NEW."id" IS NOT NULL THEN hex(CAST(NEW."id" AS BLOB)) END AS topic UNION SELECT 'order' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='orders';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_orders" AFTER DELETE ON "orders" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'orders',json_array(OLD."id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN OLD."id" IS NOT NULL THEN hex(CAST(OLD."id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);

END;
CREATE TRIGGER "_sync_BEFORE_INSERT_order_lines" BEFORE INSERT ON "order_lines" BEGIN
DELETE FROM _sync_pending WHERE table_name='order_lines';
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'order_lines', topic FROM (SELECT 'order' || ':' || CASE WHEN prior."order_id" IS NOT NULL THEN hex(CAST(prior."order_id" AS BLOB)) END AS topic FROM "order_lines" AS prior WHERE prior."order_id"=NEW."order_id" AND prior."product_id"=NEW."product_id") WHERE topic IS NOT NULL;
INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT 'order_lines', topic FROM (SELECT 'product' || ':' || CASE WHEN prior."product_id" IS NOT NULL THEN hex(CAST(prior."product_id" AS BLOB)) END AS topic FROM "order_lines" AS prior WHERE prior."order_id"=NEW."order_id" AND prior."product_id"=NEW."product_id") WHERE topic IS NOT NULL;
END;
CREATE TRIGGER "_sync_AFTER_INSERT_order_lines" AFTER INSERT ON "order_lines" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN NEW."order_id" IS NOT NULL THEN hex(CAST(NEW."order_id" AS BLOB)) END AS topic UNION SELECT 'product' || ':' || CASE WHEN NEW."product_id" IS NOT NULL THEN hex(CAST(NEW."product_id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='order_lines') WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'order_lines',json_array(NEW."order_id",NEW."product_id"),'INSERT' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN NEW."order_id" IS NOT NULL THEN hex(CAST(NEW."order_id" AS BLOB)) END AS topic UNION SELECT 'product' || ':' || CASE WHEN NEW."product_id" IS NOT NULL THEN hex(CAST(NEW."product_id" AS BLOB)) END AS topic UNION SELECT topic FROM _sync_pending WHERE table_name='order_lines') WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='order_lines';
END;
CREATE TRIGGER "_sync_AFTER_UPDATE_order_lines" AFTER UPDATE ON "order_lines" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN NEW."order_id" IS NOT NULL THEN hex(CAST(NEW."order_id" AS BLOB)) END AS topic UNION SELECT 'product' || ':' || CASE WHEN NEW."product_id" IS NOT NULL THEN hex(CAST(NEW."product_id" AS BLOB)) END AS topic UNION SELECT 'order' || ':' || CASE WHEN OLD."order_id" IS NOT NULL THEN hex(CAST(OLD."order_id" AS BLOB)) END AS topic UNION SELECT 'product' || ':' || CASE WHEN OLD."product_id" IS NOT NULL THEN hex(CAST(OLD."product_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'order_lines',json_array(NEW."order_id",NEW."product_id"),'UPDATE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN NEW."order_id" IS NOT NULL THEN hex(CAST(NEW."order_id" AS BLOB)) END AS topic UNION SELECT 'product' || ':' || CASE WHEN NEW."product_id" IS NOT NULL THEN hex(CAST(NEW."product_id" AS BLOB)) END AS topic UNION SELECT 'order' || ':' || CASE WHEN OLD."order_id" IS NOT NULL THEN hex(CAST(OLD."order_id" AS BLOB)) END AS topic UNION SELECT 'product' || ':' || CASE WHEN OLD."product_id" IS NOT NULL THEN hex(CAST(OLD."product_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);
DELETE FROM _sync_pending WHERE table_name='order_lines';
END;
CREATE TRIGGER "_sync_AFTER_DELETE_order_lines" AFTER DELETE ON "order_lines" BEGIN
INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN OLD."order_id" IS NOT NULL THEN hex(CAST(OLD."order_id" AS BLOB)) END AS topic UNION SELECT 'product' || ':' || CASE WHEN OLD."product_id" IS NOT NULL THEN hex(CAST(OLD."product_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,'order_lines',json_array(OLD."order_id",OLD."product_id"),'DELETE' FROM _sync_topic WHERE topic IN (SELECT DISTINCT topic FROM (SELECT 'order' || ':' || CASE WHEN OLD."order_id" IS NOT NULL THEN hex(CAST(OLD."order_id" AS BLOB)) END AS topic UNION SELECT 'product' || ':' || CASE WHEN OLD."product_id" IS NOT NULL THEN hex(CAST(OLD."product_id" AS BLOB)) END AS topic) WHERE topic IS NOT NULL);

END;
