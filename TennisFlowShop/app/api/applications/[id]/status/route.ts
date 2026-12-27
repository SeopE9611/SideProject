import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import clientPromise from "@/lib/mongodb";
import { getPortfolioDemoAdminMutationBlock } from "@/lib/admin/portfolio-demo-readonly.server";
import { handleUpdateApplicationStatus } from "@/app/features/stringing-applications/api/handlers";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session || session.user.role !== "admin" || !session.user.id) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  const demoMutationBlock = getPortfolioDemoAdminMutationBlock(req);
  if (demoMutationBlock) return demoMutationBlock;

  return handleUpdateApplicationStatus(req, { params: await params }, {
    db: (await clientPromise).db(),
    userId: session.user.id,
  });
}
