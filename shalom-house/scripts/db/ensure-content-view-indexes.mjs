import { MongoClient } from "mongodb";
import { INDEX_COLLECTION_GROUPS, toCreateIndexSpecs } from "./index-specs.mjs";

const uri = process.env.SHALOM_MONGODB_URI;
if (!uri) throw new Error("SHALOM_MONGODB_URI가 설정되지 않았습니다.");

const client = new MongoClient(uri);
try {
  await client.connect();
  const database = client.db(process.env.SHALOM_MONGODB_DB || "shalom_house");
  for (const name of INDEX_COLLECTION_GROUPS.contentViews) {
    await database.collection(name).createIndexes(toCreateIndexSpecs(name));
  }
  console.log("조회수 중복 방지 인덱스를 확인했습니다.");
} finally {
  await client.close();
}
