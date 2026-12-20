import { readMemberCardRecovery } from "@/app/features/stringing-applications/api/member-card-recovery";
import {
  getMemberIntentMode, intentError, isMemberIntentId, isMemberIntentMutation, readMemberIntentState, startMemberIntent,
} from "@/app/features/stringing-applications/api/member-submission-intent";
import { verifyAccessToken } from "@/lib/auth.utils";
import { getDb } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

function response(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function readMember() {
  const token = (await cookies()).get("accessToken")?.value;
  const id = token ? verifyAccessToken(token)?.sub : null;
  if (!isMemberIntentId(id)) throw intentError("MEMBER_REQUIRED", "로그인 후 이용해 주세요.", 401);
  return new ObjectId(id);
}

function failure(error: unknown) {
  if (error instanceof Error && "status" in error && typeof error.status === "number" && "code" in error) {
    return response({ code: error.code, message: error.message }, error.status);
  }
  console.error("[stringing member intent]", error);
  return response({ code: "INTENT_UNAVAILABLE", message: "신청 상태를 확인하지 못했습니다." }, 500);
}

export async function GET(req: Request) {
  try {
    const userId = await readMember();
    const params = new URL(req.url).searchParams;
    const id = params.get("intentId");
    if (id !== null && !isMemberIntentId(id)) throw intentError("INVALID_INTENT", "신청 의도 ID를 확인해 주세요.", 400);
    const db = await getDb();
    const mode = await getMemberIntentMode(db);
    if (mode === "legacy") throw intentError("INTENT_DISABLED", "신청 의도 기능을 사용할 수 없습니다.", 404);
    const state = await readMemberIntentState(db, userId, id ? new ObjectId(id) : undefined);
    if (params.get("recovery") === "1" && !id) {
      return response({ mode, ...state, ...await readMemberCardRecovery(db, userId) });
    }
    return response({ mode, ...state });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(req: Request) {
  try {
    const userId = await readMember();
    if (!isMemberIntentMutation(req)) throw intentError("INVALID_ORIGIN", "요청 출처를 확인해 주세요.", 403);
    const body = await req.json().catch(() => null);
    if (!body || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0 ||
        body.expectedVersion > Number.MAX_SAFE_INTEGER - 2 || typeof body.owner !== "string") {
      throw intentError("INVALID_INTENT", "신청 상태 버전을 확인해 주세요.", 400);
    }
    if (body.owner !== `member:${userId}`) throw intentError("OWNER_CHANGED", "로그인 상태를 다시 확인해 주세요.", 403);
    const result = await startMemberIntent(await getDb(), userId, body.expectedVersion);
    return response(result, result.started ? 201 : 200);
  } catch (error) {
    return failure(error);
  }
}
