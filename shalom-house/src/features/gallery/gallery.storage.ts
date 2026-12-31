import "server-only";
import { getGalleryPrivateBucketName as getConfiguredGalleryPrivateBucketName, getSupabaseAdminClient } from "@/lib/supabase-admin";

export const getGalleryPrivateBucketName = () => getConfiguredGalleryPrivateBucketName();

const privateGalleryObjectPathPattern = /^shalom-house\/gallery\/[a-f0-9]{24}\/image\.webp$/;

function assertPrivateGalleryStorageLocation(bucket: string, objectPath: string): void {
  if (bucket !== getGalleryPrivateBucketName() || !privateGalleryObjectPathPattern.test(objectPath)) {
    throw new Error("활동사진 Storage 위치가 허용된 범위가 아닙니다.");
  }
}

export async function uploadPrivateGalleryImage(
  objectPath: string,
  imageBuffer: Buffer,
): Promise<{ bucket: string; objectPath: string; storageId: string }> {
  const bucket = getGalleryPrivateBucketName();
  assertPrivateGalleryStorageLocation(bucket, objectPath);

  const { data, error } = await getSupabaseAdminClient().storage.from(bucket).upload(objectPath, imageBuffer, {
    contentType: "image/webp",
    upsert: false,
  });

  if (error || data?.path !== objectPath) {
    throw new Error("비공개 활동사진 업로드에 실패했습니다.");
  }

  return { bucket, objectPath, storageId: data.id };
}

// 같은 경로에 다시 생성된 객체와 같은 ID로 덮어쓴 다른 내용을 모두 보호한다.
export async function matchesGalleryUpload(
  uploaded: { bucket: string; objectPath: string; storageId: string },
  original: Buffer,
): Promise<boolean> {
  const { bucket, objectPath, storageId } = uploaded;
  assertPrivateGalleryStorageLocation(bucket, objectPath);
  if (typeof storageId !== "string" || !storageId.trim()) return false;
  const { data, error } = await getSupabaseAdminClient().storage.from(bucket).info(objectPath);
  if (error || data?.id !== storageId || data.bucketId !== bucket || data.name !== objectPath) return false;
  const blob = await downloadPrivateGalleryImage(bucket, objectPath);
  return blob.size === original.length && original.equals(Buffer.from(await blob.arrayBuffer()));
}

export async function downloadPrivateGalleryImage(bucket: string, objectPath: string): Promise<Blob> {
  assertPrivateGalleryStorageLocation(bucket, objectPath);
  const { data, error } = await getSupabaseAdminClient().storage.from(bucket).download(objectPath);

  if (error || !data) {
    throw new Error("비공개 활동사진을 불러오지 못했습니다.");
  }

  return data;
}

export async function removePrivateGalleryImage(bucket: string, objectPath: string): Promise<void> {
  assertPrivateGalleryStorageLocation(bucket, objectPath);
  const { error } = await getSupabaseAdminClient().storage.from(bucket).remove([objectPath]);

  if (error) {
    throw new Error("비공개 활동사진 보상 삭제에 실패했습니다.");
  }
}
