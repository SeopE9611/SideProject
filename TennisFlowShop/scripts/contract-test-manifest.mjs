import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const testsDirectory = resolve(process.cwd(), "tests");

export const coreContractFiles = [
  "stringing-package-atomicity.core.test.mjs",
  "payment-session-indexes.core.test.mjs",
  "private-payment-approval.core.test.mjs",
  "nice-purchase-intent.core.test.mjs",
  "nice-reconciliation.core.test.mjs",
  "nice-reconciliation-compare.core.test.mjs",
  "nice-reconciliation-ui.core.test.mjs",
  "nice-reconciliation-recovery.core.test.mjs",
  "payment-lifecycle-view.core.test.mjs",
  "linked-order-stage.core.test.mjs",
  "admin-order-fulfillment.core.test.mjs",
  "order-idempotency-recovery.core.test.mjs",
  "payment-event-reporting.core.test.mjs",
  "toss-payment-lookup.core.test.mjs",
  "nice-cancel-error-origin.core.test.mjs",
  "nice-payment-lookup.core.test.mjs",
  "nice-payment-cancel.core.test.mjs",
  "admin-board-detail-actions.contract.test.mjs",
  "admin-board-edit.contract.test.mjs",
  "admin-community-posts-metrics.contract.test.mjs",
  "admin-community-reports-status.contract.test.mjs",
  "admin-mutation-authz.contract.test.mjs",
  "admin-points-history.contract.test.mjs",
  "admin-rental-list-work.contract.test.mjs",
  "admin-rental-handover.core.test.mjs",
  "apps-in-toss-toss-pay-contract.test.mjs",
  "apps-in-toss-activity.contract.test.mjs",
  "apps-in-toss-live-readiness.contract.test.mjs",
  "apps-in-toss-payment-execution.contract.test.mjs",
  "apps-in-toss-payment-snapshot.contract.test.mjs",
  "apps-in-toss-payment-finalization.contract.test.mjs",
  "apps-in-toss-racket-purchase-idempotency.core.test.mjs",
  "apps-in-toss-racket-rental.core.test.mjs",
  "racket-paid-rental-availability.core.test.mjs",
  "apps-in-toss-payment-refund.contract.test.mjs",
  "apps-in-toss-payment-completion.contract.test.mjs",
  "apps-in-toss-admin-reconciliation.contract.test.mjs",
  "apps-in-toss-admin-status-check.contract.test.mjs",
  "apps-in-toss-admin-recovery.contract.test.mjs",
  "board-public-url-policy.contract.test.mjs",
  "boards-rich-text-content.contract.test.mjs",
  "community-access-and-moderation.contract.test.mjs",
  "community-list-query.contract.test.mjs",
  "community-posts-patch-conflict.contract.test.mjs",
  "community-rich-text-content.contract.test.mjs",
  "domain-state-transition.contract.test.mjs",
  "guest-order-access-boundary.contract.test.mjs",
  "guest-order-rental-cross-boundary.contract.test.mjs",
  "guest-rental-access-boundary.contract.test.mjs",
  "mypage-rental-detail-state.contract.test.mjs",
  "mypage-stringing-application-priority.contract.test.mjs",
  "mypage-stringing-detail-state.contract.test.mjs",
  "portfolio-demo-readonly.core.test.mjs",
  "portfolio-demo-interactive.core.test.mjs",
  "rich-text-sanitize-policy.contract.test.mjs",
  "rich-text-validation-behavior.contract.test.mjs",
  "security-contract.test.mjs",
  "stringing-single-payment.contract.test.mjs",
  "review-target-resolver.test.mjs",
  "review-write-flow.test.mjs",
  "public-review-surface.test.mjs",
  "review-security-integrity.core.test.mjs",
  "review-summary-cache.test.mjs",
  "review-api-policy.core.test.mjs",
  "review-management-context.core.test.mjs",
];

export const advisoryContractFiles = [
  "admin-boards-brand-compat.contract.test.mjs",
  "admin-core-data-consistency.advisory.test.mjs",
  "admin-operations-count-consistency.advisory.test.mjs",
  "admin-order-detail-display.contract.test.mjs",
  "admin-package-read-model.contract.test.mjs",
  "admin-swr-retry-consumers.contract.test.mjs",
  "admin-boards-metrics.snapshot.test.mjs",
  "apps-in-toss-rackets.contract.test.mjs",
  "apps-in-toss-racket-purchase-payment.contract.test.mjs",
  "apps-in-toss-racket-purchase-ui.contract.test.mjs",
  "apps-in-toss-racket-rental-ui.contract.test.mjs",
  "apps-in-toss-admin-reconciliation-ui.advisory.test.mjs",
  "board-unsaved-changes-navigation.contract.test.mjs",
  "checkout-success-links.contract.test.mjs",
  "community-rich-text-ui.contract.test.mjs",
  "display-policy-contract.test.mjs",
  "mypage-confirmation-items-contract.test.mjs",
  "mypage-pass-state.contract.test.mjs",
  "mypage-transaction-flow-state.contract.test.mjs",
  "notice-rich-text-ui.contract.test.mjs",
  "package-order-success-access.contract.test.mjs",
  "package-order-success-state.contract.test.mjs",
  "portfolio-demo-readonly.advisory.test.mjs",
  "review-api-policy.test.mjs",
  "review-security-integrity.test.mjs",
  "review-domain-contract.test.mjs",
  "review-management-context.test.mjs",
  "review-summary-cache.advisory.test.mjs",
  "swr-retry-consumers.contract.test.mjs",
  "typescript-project-boundary.contract.test.mjs",
];

function registeredFiles(files) {
  return files.map((file) => resolve(testsDirectory, file));
}

export function validateContractTestManifest() {
  const all = [...coreContractFiles, ...advisoryContractFiles];
  const duplicates = all.filter((file, index) => all.indexOf(file) !== index);
  const missingFiles = all.filter((file) => !existsSync(resolve(testsDirectory, file)));
  const testFiles = readdirSync(testsDirectory).filter((file) => file.endsWith(".test.mjs"));
  const required = testFiles.filter(
    (file) =>
      file.endsWith(".contract.test.mjs") ||
      file.endsWith("-contract.test.mjs") ||
      file.endsWith(".core.test.mjs") ||
      file.endsWith(".advisory.test.mjs"),
  );
  const unregistered = required.filter((file) => !all.includes(file));
  if (duplicates.length || missingFiles.length || unregistered.length) {
    throw new Error(
      `[contract manifest] 등록 중복: ${[...new Set(duplicates)].join(", ") || "없음"}; ` +
        `존재하지 않는 파일: ${missingFiles.join(", ") || "없음"}; ` +
        `manifest 누락 파일: ${unregistered.join(", ") || "없음"}`,
    );
  }
}

export function getContractTestFiles(kind) {
  validateContractTestManifest();
  if (kind === "core") return registeredFiles(coreContractFiles);
  if (kind === "advisory") return registeredFiles(advisoryContractFiles);
  throw new Error(`[contract manifest] 알 수 없는 테스트 종류: ${String(kind)}`);
}
