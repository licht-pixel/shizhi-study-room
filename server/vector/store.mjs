import pg from "pg";
import { readFileSync } from "node:fs";
import { validateVectors } from "./embedder.mjs";
export function createVectorStore(config) {
  const { passwordFile, ...settings } = config.postgres;
  const pool = new pg.Pool({
    ...settings,
    password: () => readFileSync(passwordFile, "utf8").trim(),
    max: 3,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    statement_timeout: 15000,
    allowExitOnIdle: true,
  });
  pool.on("error", () => {}); // Request failures are surfaced as degraded status by the service.
  let initialized = null;
  function initialize() {
    if (!initialized)
      initialized = (async () => {
        if (config.dimensions !== 768)
          throw new Error("VECTOR_DIMENSIONS_UNSUPPORTED");
        await pool.query(`CREATE EXTENSION IF NOT EXISTS vector;
        CREATE TABLE IF NOT EXISTS study_vectors(
          user_id text NOT NULL,doc_id text NOT NULL,chunk_id text NOT NULL,model_id text NOT NULL,
          content_hash text NOT NULL,window_no integer NOT NULL,embedding vector(768) NOT NULL,
          PRIMARY KEY(user_id,chunk_id,model_id,window_no));
        CREATE INDEX IF NOT EXISTS study_vectors_scope ON study_vectors(user_id,model_id,doc_id);`);
      })().catch((e) => {
        initialized = null;
        throw e;
      });
    return initialized;
  }
  return {
    async initialize() {
      await initialize();
      await pool.query("SELECT 1");
    },
    async cached(uid, doc, model) {
      await initialize();
      return (
        await pool.query(
          "SELECT chunk_id,content_hash,count(*) AS windows FROM study_vectors WHERE user_id=$1 AND doc_id=$2 AND model_id=$3 GROUP BY chunk_id,content_hash",
          [uid, doc, model],
        )
      ).rows;
    },
    async inspect(uid, doc, model, ids) {
      if (!ids.length) return [];
      await initialize();
      return (
        await pool.query(
          `SELECT user_id,doc_id,chunk_id,model_id,content_hash,window_no,
            embedding::text AS embedding
          FROM study_vectors
          WHERE user_id=$1 AND doc_id=$2 AND model_id=$3 AND chunk_id=ANY($4::text[])
          ORDER BY chunk_id,window_no`,
          [uid, doc, model, ids],
        )
      ).rows;
    },
    async put(row, vectors) {
      validateVectors(vectors, config.dimensions);
      await initialize();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "DELETE FROM study_vectors WHERE user_id=$1 AND chunk_id=$2 AND model_id=$3",
          [row.user_id, row.id, config.modelId],
        );
        for (let i = 0; i < vectors.length; i++)
          await client.query(
            "INSERT INTO study_vectors VALUES($1,$2,$3,$4,$5,$6,$7::vector)",
            [
              row.user_id,
              row.doc_id,
              row.id,
              config.modelId,
              row.hash,
              i,
              JSON.stringify(vectors[i]),
            ],
          );
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    async finish(uid, doc, model, ids) {
      await initialize();
      await pool.query(
        "DELETE FROM study_vectors WHERE user_id=$1 AND doc_id=$2 AND (model_id<>$3 OR NOT(chunk_id=ANY($4::text[])))",
        [uid, doc, model, ids],
      );
    },
    async remove(uid, doc) {
      await initialize();
      await pool.query(
        "DELETE FROM study_vectors WHERE user_id=$1 AND doc_id=$2",
        [uid, doc],
      );
    },
    async search(uid, ids, model, vector, limit = 30) {
      if (!ids.length) return [];
      validateVectors([vector], config.dimensions);
      await initialize();
      // Exact cosine search AFTER tenant/book filters, not a global ANN LIMIT.
      return (
        await pool.query(
          `SELECT chunk_id,MIN(embedding <=> $1::vector) AS distance
        FROM study_vectors WHERE user_id=$2 AND model_id=$3 AND doc_id=ANY($4::text[])
        GROUP BY chunk_id ORDER BY distance,chunk_id LIMIT $5`,
          [JSON.stringify(vector), uid, model, ids, limit],
        )
      ).rows;
    },
    async close() {
      await pool.end();
    },
  };
}
