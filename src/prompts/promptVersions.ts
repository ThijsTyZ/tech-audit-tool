/**
 * The version of every AI aspect's prompts. Each aspect keeps its prompts in one module in this
 * directory; `promptVersions.consistency.test.ts` hashes that module and fails when the hash no
 * longer matches `fingerprint`, so a prompt cannot change without a decision about its version.
 *
 * When you change a prompt: bump `version`, update `fingerprint` to the hash the test prints,
 * run `npm run eval -- --ai` and put the per-aspect delta it reports in the PR. A change that
 * leaves the prompt text as it was (a refactor, a comment) only updates `fingerprint`.
 */
export interface AiPromptVersion {
  /** Raised by one for every change to the prompt text. */
  readonly version: number;
  /** The module in `src/prompts/` holding the aspect's prompts. */
  readonly module: string;
  /** First 16 hex characters of the SHA-256 of that module, line endings normalized to `\n`. */
  readonly fingerprint: string;
}

export const aiPromptVersions: Readonly<Record<string, AiPromptVersion>> = {
  'ai-readiness': { version: 1, module: 'aiReadinessPrompt.ts', fingerprint: '29384a12f9b071f3' },
  'architecture-analysis': {
    version: 1,
    module: 'architecturePrompt.ts',
    fingerprint: '63315442e847e5ed',
  },
  'commit-message-quality': {
    version: 1,
    module: 'commitMessageQualityPrompt.ts',
    fingerprint: '83cb306e559d0f2b',
  },
  documentation: { version: 1, module: 'documentationPrompt.ts', fingerprint: '60d1d59b342c1876' },
  'naming-analysis': {
    version: 1,
    module: 'namingAnalysisPrompt.ts',
    fingerprint: '2f449199ba342158',
  },
  'onboarding-readiness': {
    version: 1,
    module: 'onboardingReadinessPrompt.ts',
    fingerprint: 'f2ff2dfd75d8a5b2',
  },
  'pr-description': {
    version: 1,
    module: 'prDescriptionPrompt.ts',
    fingerprint: '1160e0128d75077f',
  },
};

/**
 * Aspects that declare an `aiMode` but send no prompt of their own, so they have no prompt
 * version. The consistency test fails when an aspect with an `aiMode` is in neither list.
 */
export const aspectsWithoutAiPrompt: ReadonlySet<string> = new Set([
  'ai-code-quality',
  'data-flow',
]);

/** The prompt version of an aspect, or undefined for an aspect without AI prompts. */
export function aiPromptVersionOf(aspectId: string): number | undefined {
  return aiPromptVersions[aspectId]?.version;
}
