/**
 * Returns the highest applied schema version, or `null` when the database has
 * not been migrated (the bookkeeping table is missing or empty).
 *
 * Any other database failure propagates: an unreachable D1 is an outage, not a
 * missing migration, and should surface as a 500 rather than a cheerful 503.
 */
export async function readSchemaVersion(db: D1Database): Promise<number | null> {
  try {
    const row = await db
      .prepare('SELECT MAX(version) AS version FROM schema_version')
      .first<{ version: number | null }>();
    return row?.version ?? null;
  } catch (err) {
    if (isMissingTable(err)) {
      return null;
    }
    throw err;
  }
}

function isMissingTable(err: unknown): boolean {
  return err instanceof Error && err.message.includes('no such table');
}
