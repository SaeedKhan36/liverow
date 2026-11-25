
 CREATE TABLE IF NOT EXISTS _sync_topic(topic text PRIMARY KEY,version bigint NOT NULL,acked bigint NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS _sync_meta(singleton integer PRIMARY KEY CHECK(singleton=1), epoch text NOT NULL,schema_version integer NOT NULL);
 INSERT INTO _sync_meta VALUES (1,gen_random_uuid()::text,1) ON CONFLICT DO NOTHING;
 CREATE TABLE IF NOT EXISTS _sync_mutation(user_id text NOT NULL,mutation_id text NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,mutation_id));
 CREATE TABLE IF NOT EXISTS _sync_log(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,xact xid8 NOT NULL DEFAULT pg_current_xact_id(),topic text NOT NULL,version bigint NOT NULL,table_name text NOT NULL,row_id jsonb NOT NULL,op text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS _sync_log_xact ON _sync_log(xact);
CREATE OR REPLACE FUNCTION "_sync_track_085154084c7427596104bc42f51f59f6"() RETURNS trigger LANGUAGE plpgsql AS 'DECLARE affected text[] := ''{}''; item text; current_version bigint; row_key jsonb;
  BEGIN
   IF TG_OP <> ''INSERT'' THEN affected:=affected || ARRAY[''team'' || '':'' || upper(encode(convert_to(OLD."team"::text,''UTF8''),''hex''))]; row_key:=jsonb_build_array(OLD."id"); END IF;
   IF TG_OP <> ''DELETE'' THEN affected:=affected || ARRAY[''team'' || '':'' || upper(encode(convert_to(NEW."team"::text,''UTF8''),''hex''))]; row_key:=jsonb_build_array(NEW."id"); END IF;
   FOR item IN SELECT DISTINCT value FROM unnest(affected) AS value WHERE value IS NOT NULL ORDER BY value LOOP
    INSERT INTO _sync_topic(topic,version) VALUES(item,1) ON CONFLICT(topic) DO UPDATE SET version=_sync_topic.version+1 RETURNING version INTO current_version;
    INSERT INTO _sync_log(topic,version,table_name,row_id,op) VALUES(item,current_version,TG_TABLE_NAME,row_key,TG_OP);
   END LOOP;
   RETURN NULL;
  END';
 DROP TRIGGER IF EXISTS "_sync_track" ON "tasks";
 CREATE TRIGGER "_sync_track" AFTER INSERT OR UPDATE OR DELETE ON "tasks" FOR EACH ROW EXECUTE FUNCTION "_sync_track_085154084c7427596104bc42f51f59f6"();
CREATE OR REPLACE FUNCTION "_sync_track_17373ca1c7634a4be4a13861a891abd9"() RETURNS trigger LANGUAGE plpgsql AS 'DECLARE affected text[] := ''{}''; item text; current_version bigint; row_key jsonb;
  BEGIN
   IF TG_OP <> ''INSERT'' THEN affected:=affected || ARRAY[''team'' || '':'' || upper(encode(convert_to(OLD."team"::text,''UTF8''),''hex''))]; row_key:=jsonb_build_array(OLD."id"); END IF;
   IF TG_OP <> ''DELETE'' THEN affected:=affected || ARRAY[''team'' || '':'' || upper(encode(convert_to(NEW."team"::text,''UTF8''),''hex''))]; row_key:=jsonb_build_array(NEW."id"); END IF;
   FOR item IN SELECT DISTINCT value FROM unnest(affected) AS value WHERE value IS NOT NULL ORDER BY value LOOP
    INSERT INTO _sync_topic(topic,version) VALUES(item,1) ON CONFLICT(topic) DO UPDATE SET version=_sync_topic.version+1 RETURNING version INTO current_version;
    INSERT INTO _sync_log(topic,version,table_name,row_id,op) VALUES(item,current_version,TG_TABLE_NAME,row_key,TG_OP);
   END LOOP;
   RETURN NULL;
  END';
 DROP TRIGGER IF EXISTS "_sync_track" ON "members";
 CREATE TRIGGER "_sync_track" AFTER INSERT OR UPDATE OR DELETE ON "members" FOR EACH ROW EXECUTE FUNCTION "_sync_track_17373ca1c7634a4be4a13861a891abd9"();
