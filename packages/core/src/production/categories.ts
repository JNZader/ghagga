/**
 * Production-quality finding categories judged from a pull-request diff.
 *
 * These categories are separate from `security`. The ghagga/security check
 * keys off security categories and sources, so a migration, resilience,
 * performance, CI/CD, or correctness finding cannot fail that check.
 */

export const PRODUCTION_CATEGORIES = [
  'migration',
  'resilience',
  'performance',
  'cicd',
  'correctness',
] as const;

export type ProductionCategory = (typeof PRODUCTION_CATEGORIES)[number];

const PRODUCTION_CATEGORY_SET = new Set<string>(PRODUCTION_CATEGORIES);

/** True when the finding belongs to a production-quality category. */
export function isProductionCategory(category: string | undefined): boolean {
  if (!category) return false;
  return PRODUCTION_CATEGORY_SET.has(category.trim().toLowerCase());
}

/** Sources stamped by the built-in diff scanners and optional production tools. */
export const PRODUCTION_SOURCES = new Set([
  'migration-scan',
  'resilience-scan',
  'performance-scan',
  'cicd-scan',
  'squawk',
  'actionlint',
]);
