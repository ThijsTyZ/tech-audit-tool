import { type AspectMetadata } from './aspects';

/**
 * Aspects excluded from the fast subset even though they are PR-relevant and
 * need no Docker/local tooling: they call out to the network or need a build
 * artifact, which would make a pre-commit hook or an on-save editor run
 * unpredictably slow.
 */
const slowFastModeExclusions = new Set<string>(['transitive-vulnerability-depth', 'bundle-budget']);

/**
 * Aspects excluded from the fast subset because they judge the project as a whole: the
 * pre-commit hook and live diagnostics hand them only the staged or saved files, so a
 * header configured in an untouched file would be reported as missing, a helper whose
 * importing client component is not among those files would be checked as server code, and a
 * font's WOFF2 version or a compressing proxy config outside them would be missed.
 */
const projectWideFastModeExclusions = new Set<string>([
  'security-headers',
  'nextjs-patterns',
  'resource-efficiency',
]);

/**
 * Whether an aspect judges the whole project and so cannot run on staged or saved files
 * alone. Every path that hands an aspect only part of the files must skip it.
 */
export function isProjectWideAspect(aspectId: string): boolean {
  return projectWideFastModeExclusions.has(aspectId);
}

/**
 * Whether an aspect is cheap and self-contained enough for the interactive
 * paths — the pre-commit hook and the editor's live diagnostics — where the
 * developer is waiting for the result.
 */
export function isFastModeEligible(aspect: AspectMetadata): boolean {
  if (!aspect.isPullRequestRelevant) return false;
  if (aspect.isDockerRequired === true) return false;
  if (aspect.isLocalToolingRequired === true) return false;
  if (slowFastModeExclusions.has(aspect.id)) return false;
  if (isProjectWideAspect(aspect.id)) return false;
  return aspect.create().aiMode === undefined;
}
