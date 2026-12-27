import type { ClientSession, Db, Document } from "mongodb";
import { ObjectId } from "mongodb";

type RentalListLink = { _id?: unknown; stringingApplicationId?: unknown; userId?: unknown };

export async function getLinkedRentalApplications(
  db: Db,
  rentals: RentalListLink[],
  { session, forMutation = false }: { session?: ClientSession; forMutation?: boolean } = {},
) {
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
    session,
    projection: { _id: 1, status: 1, rentalId: 1, paymentSource: 1, stringDetails: 1, collectionMethod: 1, stringNames: 1, applicationSummary: 1,
      ...(forMutation ? { orderId: 1, userId: 1, packageApplied: 1, paymentInfo: 1, cancelRequest: 1 } : {}),
    },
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
    const rental = rentals[index];
    const explicitMismatch = forMutation && Boolean(explicitIds[index] && !explicit);
    const mutationConflict = forMutation && application && (
      !ObjectId.isValid(String(application._id)) ||
      Boolean(application.orderId ||
        (application.paymentInfo?.provider && application.paymentInfo.provider !== "package")) ||
      (source !== "" && source !== `rental:${id}`) ||
      String(application.userId ?? "") !== String(rental.userId ?? "") ||
      (!application.rentalId && source !== `rental:${id}`)
    );
    let otherParent = false;
    if (forMutation && application && !mutationConflict && ObjectId.isValid(id)) {
      const reference = { stringingApplicationId: { $in: [application._id, String(application._id)] } };
      const options = { session, projection: { _id: 1 } };
      otherParent = Boolean(
        await db.collection("rental_orders").findOne({ ...reference, _id: { $ne: new ObjectId(id) } }, options) ||
        await db.collection("orders").findOne(reference, options),
      );
    }
    const conflict = matches.size > 1 || explicitMismatch || Boolean(mutationConflict || otherParent) || Boolean(
      (application && typeof application.status !== "string") ||
      (application?.rentalId && String(application.rentalId) !== id) ||
      (source.startsWith("rental:") && source !== `rental:${id}`) ||
      source.startsWith("order:"),
    );
    result.set(id, { application: conflict ? null : application, conflict });
  }
  return result;
}
