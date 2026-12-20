import { ObjectId, type ClientSession, type Db } from "mongodb";

const heads = (db: Db) => db.collection<{
  _id: string;
  version: number;
  intentId?: ObjectId;
}>("stringing_nice_intent_heads");

const intents = (db: Db) => db.collection<MemberSubmissionIntent>("stringing_nice_submission_intents");

type MemberSubmissionIntent = {
  _id: ObjectId;
  userId: ObjectId;
  status: "editing" | "submitted" | "discarded";
  applicationId?: ObjectId;
  requestHash?: string;
  createdAt: Date;
  submittedAt?: Date;
};

const headId = (userId: ObjectId) => `member:${userId}`;

export function intentError(code: string, message: string, status = 409) {
  return Object.assign(new Error(message), { code, status });
}

export function isMemberIntentMutation(req: Request) {
  return req.headers.get("origin") === new URL(req.url).origin &&
    req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

export function isMemberIntentId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f\d]{24}$/i.test(value);
}

export async function getMemberIntentMode(db: Db, session?: ClientSession) {
  // 활성화 전 배포할 정책 기록을 롤백 시에도 보존한다.
  const policy = await heads(db).findOne({ _id: "policy" }, { session, projection: { _id: 1 } });
  const enabled = process.env.STRINGING_MEMBER_INTENTS_ENABLED === "true";
  return policy ? (enabled ? "enabled" : "paused") : enabled ? "paused" : "legacy";
}

export async function readMemberIntent(db: Db, userId: ObjectId, id: ObjectId, session?: ClientSession) {
  const intent = await intents(db).findOne({ _id: id, userId }, { session });
  if (!intent) throw intentError("INTENT_NOT_FOUND", "신청 의도를 찾을 수 없습니다.", 404);
  return intent;
}

function publicIntent(intent: MemberSubmissionIntent | null) {
  return intent && {
    id: String(intent._id),
    status: intent.status,
    applicationId: intent.applicationId ? String(intent.applicationId) : null,
  };
}

export async function readMemberIntentState(db: Db, userId: ObjectId, id?: ObjectId, session?: ClientSession) {
  const head = await heads(db).findOne({ _id: headId(userId) }, { session });
  const selectedId = id ?? head?.intentId;
  const intent = selectedId ? await readMemberIntent(db, userId, selectedId, session) : null;
  return { owner: `member:${userId}`, version: head?.version ?? 0, intent: publicIntent(intent) };
}

export async function startMemberIntent(db: Db, userId: ObjectId, expectedVersion: number) {
  const session = db.client.startSession({ defaultTransactionOptions: { writeConcern: { w: "majority" } } });
  try {
    return await session.withTransaction(async () => {
      if (await getMemberIntentMode(db, session) !== "enabled") {
        throw intentError("INTENT_DISABLED", "새 카드 신청을 시작할 수 없습니다.", 503);
      }
      const current = await readMemberIntentState(db, userId, undefined, session);
      if (current.version !== expectedVersion || current.intent?.status === "editing") {
        return { ...current, started: false };
      }

      const intent: MemberSubmissionIntent = { _id: new ObjectId(), userId, status: "editing", createdAt: new Date() };
      const version = expectedVersion + 1;
      if (expectedVersion === 0) {
        await heads(db).insertOne({ _id: headId(userId), version, intentId: intent._id }, { session });
      } else {
        const updated = await heads(db).updateOne({ _id: headId(userId), version: expectedVersion },
          { $set: { version, intentId: intent._id } }, { session });
        if (!updated.matchedCount) throw intentError("INTENT_CONFLICT", "최신 신청 상태를 확인해 주세요.");
      }
      await intents(db).insertOne(intent, { session });
      return { owner: current.owner, version, intent: publicIntent(intent), started: true };
    });
  } catch (error) {
    // 두 요청이 첫 상태 문서를 삽입하면 패자는 승자의 상태만 조회한다.
    if (typeof error === "object" && error && "code" in error && error.code === 11000) {
      const current = await readMemberIntentState(db, userId);
      if (current.version > expectedVersion) return { ...current, started: false };
    }
    throw error;
  } finally {
    await session.endSession();
  }
}

export async function finalizeMemberIntent(
  db: Db, intent: MemberSubmissionIntent, applicationId: ObjectId, requestHash: string, session: ClientSession,
) {
  if (!session.inTransaction() || !applicationId.equals(intent._id)) {
    throw intentError("INTENT_CONFLICT", "신청 의도와 신청서를 확인해 주세요.");
  }
  const claimed = await heads(db).updateOne(
    { _id: headId(intent.userId), intentId: intent._id }, { $inc: { version: 1 } }, { session },
  );
  const saved = await intents(db).updateOne(
    { _id: intent._id, userId: intent.userId, status: "editing" },
    { $set: { status: "submitted", applicationId, requestHash, submittedAt: new Date() } }, { session },
  );
  if (!claimed.matchedCount || !saved.matchedCount) {
    throw intentError("INTENT_CONFLICT", "신청 의도가 변경되었습니다. 최신 상태를 확인해 주세요.");
  }
}
