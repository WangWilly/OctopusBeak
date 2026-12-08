/**
 * Git LFS paths the packaged App leaves out on purpose. `forge.config.cjs`
 * ignores the same paths, and `forge-config.check.mjs` keeps the two in step.
 */
export const UNPACKAGED_LFS_PREFIXES = Object.freeze(["site/"]);

export function isPackagedLfsAsset(name) {
  return !UNPACKAGED_LFS_PREFIXES.some((prefix) => name.startsWith(prefix));
}
