export type Rules = Record<
  string,
  { key: string | string[]; topics: string[] }
>;
export const defineSync = <T extends Rules>(rules: T) => rules;
export const ident = (s: string) => '"' + s.replaceAll('"', '""') + '"';
const literal = (s: string) => "'" + s.replaceAll("'", "''") + "'";

export const metadata = `
CREATE TABLE IF NOT EXISTS _sync_topic(topic TEXT PRIMARY KEY, version INTEGER NOT NULL, acked INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS _sync_topic_pending ON _sync_topic(topic) WHERE version>acked;
CREATE TABLE IF NOT EXISTS _sync_log(id INTEGER PRIMARY KEY, topic TEXT NOT NULL, version INTEGER NOT NULL, table_name TEXT NOT NULL, row_id TEXT NOT NULL, op TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE IF NOT EXISTS _sync_mutation(user_id TEXT NOT NULL, mutation_id TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL DEFAULT(unixepoch()), PRIMARY KEY(user_id, mutation_id));
CREATE TABLE IF NOT EXISTS _sync_guard(ok INTEGER NOT NULL CHECK(ok=1));
CREATE TABLE IF NOT EXISTS _sync_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1), epoch TEXT NOT NULL, schema_version INTEGER NOT NULL);
INSERT OR IGNORE INTO _sync_meta VALUES(1,lower(hex(randomblob(16))),1);
CREATE TABLE IF NOT EXISTS _sync_pending(table_name TEXT NOT NULL, topic TEXT NOT NULL, PRIMARY KEY(table_name,topic));
`.trim();

// Each placeholder occupies an entire colon-delimited segment. Hex never contains a separator.
export function segments(template: string) {
  return template.split(":").map((value) => {
    const match = /^\{([^{}]+)\}$/.exec(value);
    if (match) return { column: match[1] };
    if (!value || /[{}]/.test(value)) throw Error("Invalid topic: " + template);
    return { value };
  });
}

export function triggers(rules: Rules) {
  const output = new Map<string, string>();
  for (const [table, rule] of Object.entries(rules)) {
    const keys = [rule.key].flat();
    if (
      !keys.length ||
      !rule.topics.length ||
      table.toLowerCase().startsWith("_sync_")
    )
      throw Error("Invalid rule for " + table);
    const selectTopic = (template: string, row: string) => {
      const parts = segments(template).map((part) =>
        part.column !== undefined
          ? `CASE WHEN ${row}.${ident(part.column)} IS NOT NULL THEN hex(CAST(${row}.${ident(part.column)} AS BLOB)) END`
          : literal(part.value!),
      );
      return "SELECT " + parts.join(" || ':' || ") + " AS topic";
    };
    const topics = (row: string) =>
      rule.topics.map((template) => selectTopic(template, row)).join(" UNION ");
    const name = literal(table);
    const pending = "SELECT topic FROM _sync_pending WHERE table_name=" + name;
    const clear = "DELETE FROM _sync_pending WHERE table_name=" + name + ";";
    const add = (event: string, body: string) => {
      const id = "_sync_" + event.replace(" ", "_") + "_" + table;
      output.set(
        id,
        `CREATE TRIGGER ${ident(id)} ${event} ON ${ident(table)} BEGIN\n${body}\nEND`,
      );
    };
    // Stage the displaced topics without bumping them. Only a successful INSERT consumes them.
    const matchKey = keys
      .map((key) => "prior." + ident(key) + "=NEW." + ident(key))
      .join(" AND ");
    add(
      "BEFORE INSERT",
      clear +
        "\n" +
        rule.topics
          .map((template) => {
            const topicSql = selectTopic(template, "prior");
            return `INSERT OR IGNORE INTO _sync_pending SELECT DISTINCT ${name}, topic FROM (${topicSql} FROM ${ident(table)} AS prior WHERE ${matchKey}) WHERE topic IS NOT NULL;`;
          })
          .filter((s, i, a) => a.indexOf(s) === i)
          .join("\n"),
    );
    for (const op of ["INSERT", "UPDATE", "DELETE"]) {
      const row = op === "DELETE" ? "OLD" : "NEW";
      const selection = [
        topics(row),
        ...(op === "INSERT"
          ? [pending]
          : op === "UPDATE"
            ? [topics("OLD")]
            : []),
      ].join(" UNION ");
      const affected = `SELECT DISTINCT topic FROM (${selection}) WHERE topic IS NOT NULL`;
      const key =
        "json_array(" + keys.map((k) => row + "." + ident(k)).join(",") + ")";
      add(
        "AFTER " + op,
        `INSERT INTO _sync_topic(topic,version) SELECT topic,1 FROM (${affected}) WHERE true ON CONFLICT(topic) DO UPDATE SET version=version+1;
INSERT INTO _sync_log(topic,version,table_name,row_id,op) SELECT topic,version,${name},${key},${literal(op)} FROM _sync_topic WHERE topic IN (${affected});
${op === "DELETE" ? "" : clear}`,
      );
    }
  }
  return output;
}
export { readSnapshot } from "./snapshot";
export { d1Store } from "./store";
