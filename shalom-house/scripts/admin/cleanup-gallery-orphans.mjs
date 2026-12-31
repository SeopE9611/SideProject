import { cleanup, parse } from "./gallery-orphan-cleanup.mjs";

async function main(args) {
  parse(args);
  const env = process.env;
  const uri = env.SHALOM_MONGODB_URI;
  const url = new URL(env.SHALOM_SUPABASE_URL);
  const secret = env.SHALOM_SUPABASE_SECRET_KEY ?? env.SHALOM_SUPABASE_SERVICE_ROLE_KEY;
  const buckets = { images: env.SHALOM_SUPABASE_GALLERY_PRIVATE_BUCKET,
    documents: env.SHALOM_SUPABASE_DOCUMENTS_PRIVATE_BUCKET };
  if (!uri || !secret || url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || !buckets.images || !buckets.documents ||
      buckets.images === buckets.documents || Object.values(buckets).some(b => !/^[a-zA-Z0-9._-]+$/.test(b) ||
        b === "." || b === "..")) throw new Error();

  const { MongoClient, ObjectId } = await import("mongodb");
  const { createClient } = await import("@supabase/supabase-js");
  const client = new MongoClient(uri, { readPreference: "primary", serverSelectionTimeoutMS: 10000,
    retryWrites: false, retryReads: false });
  let report;
  try {
    const db = client.db(env.SHALOM_MONGODB_DB || "shalom_house");
    const mongoHost = client.options.srvHost || client.options.hosts.map(h => h.toString()).sort().join(",");
    let sent = false;
    const { storage } = createClient(url.origin, secret, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch(input, init) {
        if (init?.method === "DELETE") {
          if (sent) throw new Error();
          sent = true;
        }
        return fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(30000) });
      } },
    });
    report = await cleanup({ db, ObjectId, storage, buckets, mongoHost, project: url.origin, clock: Date.now }, args);
  } finally {
    try {
      await client.close();
    } catch {
      if (report) report.closeFailed = true;
    }
  }
  return report;
}

main(process.argv.slice(2)).then(report => {
  console.log(JSON.stringify(report));
  process.exitCode = report.code;
}).catch(() => {
  console.error("실행 차단 — 인수, 환경 설정 또는 연결 상태 확인 필요");
  process.exitCode = 2;
});
