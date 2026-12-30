import { MongoClient, type Db } from "mongodb";

const defaultDatabaseName = "shalom_house";

declare global {
  var shalomMongoClientPromise: Promise<MongoClient> | undefined;
}

function connectMongoClient(uri: string): Promise<MongoClient> {
  const client = new MongoClient(uri);
  const connection = client.connect();

  globalThis.shalomMongoClientPromise = connection;
  connection.catch(() => {
    if (globalThis.shalomMongoClientPromise === connection) {
      globalThis.shalomMongoClientPromise = undefined;
    }
  });

  if (process.env.VERCEL_ENV === "production") {
    void connection.then(async (connected) => {
      const { authInfo } = await connected.db("admin").command(
        { connectionStatus: 1, showPrivileges: false },
        { maxTimeMS: 2000 },
      );
      const users = authInfo?.authenticatedUsers;
      const roles = authInfo?.authenticatedUserRoles;
      const userOK = users?.length === 1 && users[0].user === "shalom_runtime_app" && users[0].db === "admin";
      const roleOK = roles?.length === 1 && roles[0].role === "shalom_runtime" && roles[0].db === "admin";
      const dbOK = (process.env.SHALOM_MONGODB_DB || defaultDatabaseName) === defaultDatabaseName;
      console.info("SHCHECK7939", { userOK, roleOK, dbOK });
    }).catch(() => console.info("SHCHECK7939 unavailable"));
  }
  return connection;
}

export async function getMongoDatabase(): Promise<Db> {
  const client = await getMongoClient();

  return client.db(process.env.SHALOM_MONGODB_DB || defaultDatabaseName);
}

export async function getMongoClient(): Promise<MongoClient> {
  const uri = process.env.SHALOM_MONGODB_URI;

  if (!uri) {
    throw new Error("SHALOM_MONGODB_URI가 설정되지 않았습니다.");
  }

  return globalThis.shalomMongoClientPromise ?? connectMongoClient(uri);
}
