import type { Db, Document } from "mongodb";
import { ObjectId } from "mongodb";

export async function getLinkedRentalStringingStatus(
  db: Db,
  rental: any,
  rentalId: string,
): Promise<string | null> {
  const links: Record<string, unknown>[] = [
    { rentalId: rental._id },
    { rentalId },
    { paymentSource: `rental:${rentalId}` },
  ];
  const applicationId = String(rental?.stringingApplicationId ?? "");
  if (ObjectId.isValid(applicationId)) {
    links.unshift({ _id: new ObjectId(applicationId) });
  }

  const application = await db
    .collection("stringing_applications")
    .findOne({ $or: links }, { projection: { status: 1 } });
  return typeof application?.status === "string" ? application.status : null;
}

type RentalListLink = { _id?: unknown; stringingApplicationId?: unknown };

export async function getLinkedRentalApplications(db: Db, rentals: RentalListLink[]) {
  const result = new Map<string, { application: Document | null; conflict: boolean }>();
  if (rentals.length === 0) return result;

  const explicitIds = rentals.map((rental) => String(rental.stringingApplicationId ?? ""));
  const rentalIds = rentals.map((rental) => String(rental._id));
  const toObjectIds = (ids: string[]) => [...new Set(ids.filter((id) => ObjectId.isValid(id)))].map((id) => new ObjectId(id));
  const applications = await db.collection("stringing_applications").find({
    $or: [
      { _id: { $in: toObjectIds(explicitIds) } },
      { rentalId: { $in: [...rentalIds, ...toObjectIds(rentalIds)] } },
      { paymentSource: { $in: rentalIds.map((id) => `rental:${id}`) } },
    ],
  }, {
    projection: { _id: 1, status: 1, rentalId: 1, paymentSource: 1, stringDetails: 1, collectionMethod: 1, stringNames: 1, applicationSummary: 1 },
  }).toArray();

  const byId = new Map(applications.map((application) => [String(application._id), application]));
  const byRentalId = new Map<string, Set<(typeof applications)[number]>>();
  for (const application of applications) {
    const source = String(application.paymentSource ?? "");
    for (const id of [String(application.rentalId ?? ""), source.startsWith("rental:") ? source.slice(7) : ""]) {
      if (!id) continue;
      const matches = byRentalId.get(id) ?? new Set();
      matches.add(application);
      byRentalId.set(id, matches);
    }
  }

  for (const [index, id] of rentalIds.entries()) {
    const explicit = byId.get(explicitIds[index].toLowerCase());
    const matches = new Set(byRentalId.get(id));
    if (explicit) matches.add(explicit);
    const application = matches.size === 1 ? [...matches][0] : null;
    // 여러 후보나 상충하는 역참조는 인도 가능 상태로 확정하지 않는다.
    const source = String(application?.paymentSource ?? "");
    const conflict = matches.size > 1 || Boolean(
      (application && typeof application.status !== "string") ||
      (application?.rentalId && String(application.rentalId) !== id) ||
      (source.startsWith("rental:") && source !== `rental:${id}`) ||
      source.startsWith("order:"),
    );
    result.set(id, { application: conflict ? null : application, conflict });
  }
  return result;
}
