// Throwaway Worker: does this account accept a SQLite-backed Durable Object in the jurisdiction `eu`?
// Steps: signal/README.md, "Test whether the Free plan accepts eu". Delete the Worker after the test. It stores one counter row and no client data.
export class Probe {
  constructor(state) {
    this.sql = state.storage.sql;
  }

  async fetch() {
    this.sql.exec("CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY, n INTEGER NOT NULL)");
    this.sql.exec("INSERT INTO probe (id, n) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET n = n + 1");
    return new Response(`row ${this.sql.exec("SELECT n FROM probe WHERE id = 1").one().n}`);
  }
}

/** One write and read in the object `probe` of the namespace; the error text if any step fails. */
async function attempt(namespaceOf) {
  try {
    const namespace = namespaceOf();
    const response = await namespace.get(namespace.idFromName("probe")).fetch("http://localhost/");
    return `ok: ${await response.text()}`;
  } catch (e) {
    return `failed: ${e}`;
  }
}

export default {
  async fetch(_request, env) {
    return Response.json({
      plain: await attempt(() => env.PROBE),
      eu: await attempt(() => env.PROBE.jurisdiction("eu")),
    });
  },
};
