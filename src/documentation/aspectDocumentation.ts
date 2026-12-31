import { type AspectMetadata, getAvailableAspects } from '../config/aspects';
import { defaultCategoryWeights } from '../core/AuditRunner';
import { type ProjectProfile } from '../core/ProjectProfileDetector';
import { type AspectCacheInput, type AuditCategory } from '../types';

/** One aspect as rendered on the documentation site. */
export interface DocumentedAspect {
  readonly metadata: AspectMetadata;
  /** Whether the aspect is only registered when an AI provider is configured. */
  readonly isAiOnly: boolean;
  readonly aiMode: 'required' | 'optional' | undefined;
  readonly isResultCacheable: boolean;
  /** Whether the aspect analyses a sample of the source files on a large repository. */
  readonly canBeSampled: boolean;
  /** Extra inputs a cached result depends on; empty when only files and config matter. */
  readonly cacheInputs: ReadonlyArray<AspectCacheInput>;
  /** How long a cached result stays valid, in milliseconds; undefined for no expiry. */
  readonly cacheTtlMs: number | undefined;
  /** Hand-written Markdown appended to the generated page, if any. */
  readonly extension: string | undefined;
}

export interface SidebarItem {
  readonly text: string;
  readonly link: string;
}

export interface SidebarGroup {
  readonly text: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- VitePress sidebar option
  readonly collapsed: boolean;
  readonly items: ReadonlyArray<SidebarItem>;
}

/** Display order and headings of the categories, matching the README "Audit Aspects" list. */
export const categoryLabels: Readonly<Record<AuditCategory, string>> = {
  typescript: 'TypeScript',
  quality: 'Code Quality',
  eslint: 'ESLint',
  architecture: 'Architecture',
  process: 'Process',
  security: 'Security',
  privacy: 'Privacy',
  devops: 'DevOps',
  vibecheck: 'Vibe Check',
};

const profileFlagLabels: Readonly<Record<keyof ProjectProfile, string>> = {
  hasReact: 'React',
  hasVue: 'Vue',
  hasAngular: 'Angular',
  hasSvelte: 'Svelte',
  hasNextJs: 'Next.js',
  hasNuxt: 'Nuxt',
  hasTypeScript: 'TypeScript',
  hasUi: 'a UI (frontend framework or browser code)',
  hasServer: 'a server / backend',
  hasDocker: 'Docker',
  hasLodash: 'Lodash',
  hasTestingSetup: 'a test setup',
  hasCiPipeline: 'a CI pipeline',
  hasEslint: 'ESLint',
  hasPrettier: 'Prettier',
  hasAiSdk: 'an AI SDK dependency',
};

const profileFlags = Object.keys(profileFlagLabels) as ReadonlyArray<keyof ProjectProfile>;

function profileWithOnly(flag: keyof ProjectProfile): ProjectProfile {
  const profile: Record<string, boolean> = {};
  for (const name of profileFlags) {
    profile[name] = name === flag;
  }
  return profile as unknown as ProjectProfile;
}

/**
 * Describes which projects a profile-dependent aspect applies to, by finding the profile flags
 * that each make the predicate true on their own. Returns undefined for aspects without a
 * predicate. The predicate is not an execution gate: it sets the interactive default selection
 * and filters pre-commit fast mode and the VS Code extension, but `--ci`, `--all-aspects` and
 * `ENABLED_ASPECTS` run the aspect on any project.
 */
export function describeRelevance(relevance: AspectMetadata['relevance']): string | undefined {
  if (relevance === undefined) return undefined;

  const triggers = profileFlags
    .filter((flag) => relevance(profileWithOnly(flag)))
    .map((flag) => profileFlagLabels[flag]);
  if (triggers.length === 0) {
    return 'Projects whose detected profile matches.';
  }
  return triggers.length === 1
    ? `Projects that use ${triggers[0] ?? ''}.`
    : `Projects that use ${triggers.slice(0, -1).join(', ')} or ${triggers.at(-1) ?? ''}.`;
}

function describeAi(aspect: DocumentedAspect): string {
  if (aspect.isAiOnly) {
    return 'Required: the aspect is only available when an AI provider is configured.';
  }
  if (aspect.aiMode === 'required') {
    return 'Required: without an AI provider the aspect skips its analysis.';
  }
  if (aspect.aiMode === 'optional') {
    return 'Optional: static analysis always runs; an AI provider adds deeper analysis.';
  }
  return 'Not used.';
}

/** Every registered aspect, AI-only ones included, with what its page needs from the instance. */
export function documentRegisteredAspects(
  extensions: ReadonlyMap<string, string> = new Map(),
): ReadonlyArray<DocumentedAspect> {
  // A truthy AI service includes the AI-only aspects, so every registered aspect gets a page.
  const allAspects = getAvailableAspects({});
  const nonAiAspectIds = new Set<string>(getAvailableAspects().map((aspect) => aspect.id));
  return allAspects.map((metadata) => {
    const instance = metadata.create();
    return {
      metadata,
      isAiOnly: !nonAiAspectIds.has(metadata.id),
      aiMode: instance.aiMode,
      isResultCacheable: instance.isResultCacheable !== false,
      canBeSampled: instance.canBeSampled === true,
      cacheInputs: instance.cacheInputs ?? [],
      cacheTtlMs: instance.cacheTtlMs,
      extension: extensions.get(metadata.id),
    };
  });
}

const cacheInputLabels: Readonly<Record<AspectCacheInput, string>> = {
  'ai-model': 'a change of AI provider, model or effort',
  'compiler-config': 'a change to the tsconfig chain, including an extended parent config',
  'git-head': 'a new commit (`HEAD` moved)',
  lockfile: 'a change to the lockfile, including a monorepo-root one',
};

/** How the result cache treats the aspect, for the "Result caching" row. */
export function describeCaching(aspect: DocumentedAspect): string {
  if (!aspect.isResultCacheable) return 'Always re-runs';
  const inputs = new Set(aspect.cacheInputs);
  if (aspect.aiMode !== undefined) inputs.add('ai-model');
  const triggers = [...inputs].map((input) => cacheInputLabels[input]);
  const invalidation = triggers.length === 0 ? '' : `; re-runs after ${triggers.join(' or ')}`;
  const expiry =
    aspect.cacheTtlMs === undefined
      ? ''
      : `; expires after ${Math.round(aspect.cacheTtlMs / 3_600_000).toString()} hours`;
  return `Cached between runs${invalidation}${expiry}`;
}

const yesNo = (value: boolean | undefined): string => (value === true ? 'Yes' : 'No');

/** Escapes characters VitePress would otherwise treat as Vue template syntax or HTML. */
function escapeMarkdown(text: string): string {
  return text.replaceAll('<', '&lt;').replaceAll('{{', '&#123;&#123;');
}

export function renderAspectPage(aspect: DocumentedAspect): string {
  const { metadata } = aspect;
  const relevance = describeRelevance(metadata.relevance);
  const lines: Array<string> = [
    '---',
    `title: ${JSON.stringify(metadata.name)}`,
    `description: ${JSON.stringify(metadata.description)}`,
    'editLink: false',
    '---',
    '',
    '<!-- Generated by `npm run docs:generate` from src/config/aspects.ts. Do not edit; add',
    `     hand-written content to docs/extensions/aspects/${metadata.id}.md instead. -->`,
    '',
    `# ${escapeMarkdown(metadata.name)}`,
    '',
    escapeMarkdown(metadata.description),
    '',
    '| Property | Value |',
    '| --- | --- |',
    `| Aspect id | \`${metadata.id}\` |`,
    `| Category | [${categoryLabels[metadata.category]}](./#${metadata.category}) |`,
    `| Applies to | ${relevance ?? 'All projects.'} |`,
    `| PR review mode | ${metadata.isPullRequestRelevant === true ? 'Yes — runs on changed files in `review-pr`' : 'No — full audits only'} |`,
    `| AI | ${describeAi(aspect)} |`,
    `| Requires Docker | ${yesNo(metadata.isDockerRequired)} |`,
    `| Requires local tooling | ${yesNo(metadata.isLocalToolingRequired)} |`,
    `| Result caching | ${describeCaching(aspect)} |`,
    `| Large repositories | ${aspect.canBeSampled ? 'Analyses a sample of the source files above `largeRepository.fileThreshold`' : 'Always analyses every file'} |`,
    `| Default weight | ${defaultCategoryWeights[metadata.category].toString()} (${categoryLabels[metadata.category]} category weight) |`,
    '',
    '## Scoring',
    '',
    'The aspect scores the project from 0 to 100 and reports its findings as issues with a',
    'severity (`critical`, `high`, `medium`, `low`, `info`) and an optional confidence. The',
    'overall score is the weighted mean of all aspect scores; this aspect weighs in with its',
    `category weight unless \`aspectWeights\` overrides it. See [Scoring](../guide/scoring).`,
    '',
    '## Configuration',
    '',
    'Weight or time-box the aspect in `.techauditrc.json`:',
    '',
    '```json',
    JSON.stringify(
      {
        aspectWeights: { [metadata.id]: 2 },
        aspectTimeouts: { [metadata.id]: 600_000 },
      },
      undefined,
      2,
    ),
    '```',
    '',
    `Turn it off with \`"aspects": { "disabled": ["${metadata.id}"] }\` or, for a single run,`,
    `\`DISABLED_ASPECTS=${metadata.id}\`; run only this aspect with \`ENABLED_ASPECTS=${metadata.id}\`.`,
    'See the [configuration reference](../guide/configuration).',
  ];

  if (relevance !== undefined) {
    lines.push(
      '',
      'The interactive aspect picker only pre-selects this aspect for the projects it applies to,',
      'and pre-commit fast mode and the VS Code extension skip it elsewhere. `--ci`,',
      '`--all-aspects` and `ENABLED_ASPECTS` run it on any project.',
    );
  }

  if (aspect.extension !== undefined && aspect.extension.trim() !== '') {
    lines.push('', aspect.extension.trim());
  }
  return `${lines.join('\n')}\n`;
}

function groupByCategory(
  aspects: ReadonlyArray<DocumentedAspect>,
): ReadonlyArray<readonly [AuditCategory, ReadonlyArray<DocumentedAspect>]> {
  return (Object.keys(categoryLabels) as ReadonlyArray<AuditCategory>)
    .map(
      (category) =>
        [
          category,
          aspects
            .filter((aspect) => aspect.metadata.category === category)
            .toSorted((left, right) => left.metadata.name.localeCompare(right.metadata.name)),
        ] as const,
    )
    .filter(([, categoryAspects]) => categoryAspects.length > 0);
}

export function renderAspectIndex(aspects: ReadonlyArray<DocumentedAspect>): string {
  const lines: Array<string> = [
    '---',
    'title: Audit aspects',
    'editLink: false',
    '---',
    '',
    '<!-- Generated by `npm run docs:generate` from src/config/aspects.ts. Do not edit. -->',
    '',
    '# Audit aspects',
    '',
    `Tech Audit Tool ships ${aspects.length.toString()} audit aspects. Each aspect scores one area of`,
    'the project from 0 to 100; the aspect id is used for selection and per-aspect configuration.',
  ];

  for (const [category, categoryAspects] of groupByCategory(aspects)) {
    lines.push(
      '',
      `## ${categoryLabels[category]} {#${category}}`,
      '',
      '| Aspect | Id | PR mode | Description |',
      '| --- | --- | --- | --- |',
      ...categoryAspects.map(
        ({ metadata }) =>
          `| [${escapeMarkdown(metadata.name)}](./${metadata.id}) | \`${metadata.id}\` | ` +
          `${metadata.isPullRequestRelevant === true ? '✓' : ''} | ${escapeMarkdown(metadata.description)} |`,
      ),
    );
  }
  return `${lines.join('\n')}\n`;
}

export function buildAspectSidebar(
  aspects: ReadonlyArray<DocumentedAspect>,
): ReadonlyArray<SidebarGroup> {
  return [
    { text: 'Overview', collapsed: false, items: [{ text: 'All aspects', link: '/aspects/' }] },
    ...groupByCategory(aspects).map(([category, categoryAspects]) => ({
      text: categoryLabels[category],
      collapsed: true,
      items: categoryAspects.map(({ metadata }) => ({
        text: metadata.name,
        link: `/aspects/${metadata.id}`,
      })),
    })),
  ];
}

/** Aspect ids without a generated page among `pageIds` (page file names without `.md`). */
export function findMissingAspectPages(
  aspects: ReadonlyArray<AspectMetadata>,
  pageIds: ReadonlySet<string>,
): ReadonlyArray<string> {
  return aspects.map((aspect) => aspect.id).filter((id) => !pageIds.has(id));
}

/** Hand-written extension files whose name does not match a registered aspect id. */
export function findOrphanExtensions(
  aspects: ReadonlyArray<AspectMetadata>,
  extensionIds: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const registeredIds = new Set<string>(aspects.map((aspect) => aspect.id));
  return extensionIds.filter((id) => !registeredIds.has(id));
}
