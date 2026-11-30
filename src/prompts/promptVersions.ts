/**
 * The version of every AI aspect's prompts. Each aspect keeps its prompts in one module in this
 * directory; `promptVersions.consistency.test.ts` hashes that module together with the shared
 * prompt sources below and fails when the hash no longer matches `fingerprint`, so a prompt
 * cannot change without a decision about its version.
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
  /**
   * First 16 hex characters of the SHA-256 of that module followed by `sharedPromptSources`,
   * line endings normalized to `\n`.
   */
  readonly fingerprint: string;
}

/**
 * Source files, relative to `src/`, whose text ends up in every AI aspect's prompts: the
 * untrusted-data policy and PR preamble, and the shared project context. They are part of each
 * aspect's fingerprint, so changing them raises the version of every aspect whose prompt text
 * changed (and updates the fingerprint of all of them).
 */
export const sharedPromptSources: ReadonlyArray<string> = [
  'core/aiProjectContext.ts',
  'utils/promptContext.ts',
];

export const aiPromptVersions: Readonly<Record<string, AiPromptVersion>> = {
  'ai-readiness': { version: 1, module: 'aiReadinessPrompt.ts', fingerprint: 'b5856ea083e9c94e' },
  'architecture-analysis': {
    version: 1,
    module: 'architecturePrompt.ts',
    fingerprint: '985631f7fd8f29e2',
  },
  'commit-message-quality': {
    version: 1,
    module: 'commitMessageQualityPrompt.ts',
    fingerprint: 'b16f158385424270',
  },
  documentation: { version: 1, module: 'documentationPrompt.ts', fingerprint: '803d597473e21795' },
  'naming-analysis': {
    version: 1,
    module: 'namingAnalysisPrompt.ts',
    fingerprint: '6e9da839f246cea2',
  },
  'onboarding-readiness': {
    version: 1,
    module: 'onboardingReadinessPrompt.ts',
    fingerprint: 'c4459c2dfaa9b6a9',
  },
  'pr-description': {
    version: 1,
    module: 'prDescriptionPrompt.ts',
    fingerprint: 'ba6d8c026e0ea3ac',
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
