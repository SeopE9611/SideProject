export function publicAttachmentLabel({ label, originalFileName }: { label: string; originalFileName: string }) {
  const stem = originalFileName.replace(/\.pdf$/i, "").trim();
  const display = label.trim();
  return display === stem || display.replace(/\.pdf$/i, "").trim() === stem ? "첨부 문서" : label;
}
