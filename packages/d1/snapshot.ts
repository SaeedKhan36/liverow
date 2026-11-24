// Structural types keep the adapter usable with the Worker's native D1 binding.
interface Statement {
  bind(...values: unknown[]): Statement;
}
interface Session {
  prepare(sql: string): Statement;
  batch(
    statements: Statement[],
  ): Promise<{ results: Record<string, unknown>[] }[]>;
}
export async function readSnapshot(
  db: { withSession(mode: "first-primary"): Session },
  topic: string,
  build: (session: Session) => Statement[],
) {
  const session = db.withSession("first-primary");
  const [clock, ...reads] = await session.batch([
    session
      .prepare(
        "SELECT epoch, COALESCE((SELECT version FROM _sync_topic WHERE topic=?),0) AS version FROM _sync_meta",
      )
      .bind(topic),
    ...build(session),
  ]);
  return { ...clock.results[0], results: reads.map((read) => read.results) };
}
