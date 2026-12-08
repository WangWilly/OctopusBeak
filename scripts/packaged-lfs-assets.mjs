/**
 * Git LFS paths the packaged App leaves out on purpose. `forge.config.cjs`
 * ignores the same paths, and `forge-config.check.mjs` keeps the two in step.
 * ddddocr models stay out until a CAPTCHA family's plan uses one (ADR 0165).
 */
export const UNPACKAGED_LFS_PREFIXES = Object.freeze(["site/", "src/lib/automation/server/models/ddddocr/"]);

export function isPackagedLfsAsset(name) {
  return !UNPACKAGED_LFS_PREFIXES.some((prefix) => name.startsWith(prefix));
}
