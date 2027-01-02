import { getDb } from "@/lib/mongodb";
import { isRecord, normalizeText, readCartSnapshot, type StockSnapshotRequestItem } from "@/lib/products/cart-snapshot";
import { NextResponse } from "next/server";

export async function POST(req: Request) {
  let requestedItems: StockSnapshotRequestItem[] = [];

  try {
    const body: unknown = await req.json();
    const bodyRecord = isRecord(body) ? body : {};

    const rawItems = Array.isArray(bodyRecord.items) ? bodyRecord.items : [];

    if (rawItems.length > 50) {
      return NextResponse.json(
        {
          ok: false,
          error: "tooManyItems",
        },
        {
          status: 400,
        },
      );
    }

    requestedItems = rawItems
      .map((rawItem) => {
        const item = isRecord(rawItem) ? rawItem : {};

        return {
          id: normalizeText(item.id),
          kind: item.kind === "racket" ? ("racket" as const) : undefined,
          selectedGauge: normalizeText(item.selectedGauge) || undefined,
          selectedColor: normalizeText(item.selectedColor) || undefined,
        };
      })
      .filter((item) => item.id.length > 0);
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "invalidBody",
      },
      {
        status: 400,
      },
    );
  }

  if (requestedItems.length === 0) {
    return NextResponse.json(
      {
        ok: true,
        items: [],
      },
      {
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }

  const { items } = await readCartSnapshot(await getDb(), requestedItems);

  return NextResponse.json(
    {
      ok: true,
      items,
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}
