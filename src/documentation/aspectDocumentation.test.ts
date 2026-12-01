import { describe, expect, it } from 'vitest';

import {
  type DocumentedAspect,
  buildAspectSidebar,
  categoryLabels,
  describeRelevance,
  documentRegisteredAspects,
  findMissingAspectPages,
  findOrphanExtensions,
  renderAspectIndex,
  renderAspectPage,
} from './aspectDocumentation';
import { getAvailableAspects, type AspectMetadata } from '../config/aspects';
import { type AspectId, type AuditAspect } from '../types';

const createAspect = (overrides: Partial<AspectMetadata> = {}): AspectMetadata => ({
  id: 'example-aspect' as AspectId,
  name: 'Example Aspect',
  description: 'Checks <Example> things',
  value: 'example-aspect',
  category: 'security',
  create: (): AuditAspect => {
    throw new Error('not used');
  },
  ...overrides,
});

const documented = (
  metadata: AspectMetadata,
  overrides: Partial<Omit<DocumentedAspect, 'metadata'>> = {},
): DocumentedAspect => ({
  metadata,
  isAiOnly: false,
  aiMode: undefined,
  isResultCacheable: true,
  canBeSampled: false,
  cacheInputs: [],
  cacheTtlMs: undefined,
  extension: undefined,
  ...overrides,
});

describe('describeRelevance', () => {
  it('returns undefined for aspects without a relevance predicate', () => {
    expect(describeRelevance(undefined)).toBeUndefined();
  });

  it('names the single profile flag that enables the aspect', () => {
    expect(describeRelevance((profile) => profile.hasReact)).toBe('Projects that use React.');
  });

  it('lists every flag of an or-predicate', () => {
    expect(describeRelevance((profile) => profile.hasServer || profile.hasDocker)).toBe(
      'Projects that use a server / backend or Docker.',
    );
  });

  it('falls back to a generic sentence when no single flag enables the aspect', () => {
    expect(describeRelevance((profile) => profile.hasReact && profile.hasTypeScript)).toBe(
      'Projects whose detected profile matches.',
    );
  });
});

describe('renderAspectPage', () => {
  it('renders the registry metadata, scoring and configuration', () => {
    const page = renderAspectPage(
      documented(
        createAspect({
          isPullRequestRelevant: true,
          isDockerRequired: true,
          relevance: (profile) => profile.hasServer,
        }),
        { aiMode: 'optional', isResultCacheable: false },
      ),
    );

    expect(page).toContain('title: "Example Aspect"');
    expect(page).toContain('# Example Aspect');
    expect(page).toContain('Checks &lt;Example> things');
    expect(page).toContain('| Aspect id | `example-aspect` |');
    expect(page).toContain('| Category | [Security](./#security) |');
    expect(page).toContain('| Applies to | Projects that use a server / backend. |');
    expect(page).toContain('`--all-aspects` and `ENABLED_ASPECTS` run it on any project.');
    expect(page).toContain('Yes — runs on changed files in `review-pr`');
    expect(page).toContain('Optional: static analysis always runs');
    expect(page).toContain('| Requires Docker | Yes |');
    expect(page).toContain('| Result caching | Always re-runs |');
    expect(page).toContain('| Large repositories | Always analyses every file |');
    expect(page).toContain('| Default weight | 2 (Security category weight) |');
    expect(page).toContain('"example-aspect": 600000');
    expect(page).toContain('DISABLED_ASPECTS=example-aspect');
  });

  it('applies aspects without a relevance predicate to all projects', () => {
    const page = renderAspectPage(documented(createAspect()));

    expect(page).toContain('| Applies to | All projects. |');
    expect(page).not.toContain('pre-selects this aspect');
  });

  it('distinguishes AI-only aspects from aspects that skip their analysis without AI', () => {
    expect(renderAspectPage(documented(createAspect(), { isAiOnly: true }))).toContain(
      'Required: the aspect is only available when an AI provider is configured.',
    );
    expect(renderAspectPage(documented(createAspect(), { aiMode: 'required' }))).toContain(
      'Required: without an AI provider the aspect skips its analysis.',
    );
  });

  it('appends the hand-written extension', () => {
    const page = renderAspectPage(
      documented(createAspect(), { extension: '\n## Examples\n\nBad code here.\n' }),
    );

    expect(page.trimEnd().endsWith('## Examples\n\nBad code here.')).toBe(true);
  });
});

describe('renderAspectIndex and buildAspectSidebar', () => {
  const aspects = [
    documented(createAspect({ id: 'zeta' as AspectId, name: 'Zeta', category: 'quality' })),
    documented(createAspect({ id: 'alpha' as AspectId, name: 'Alpha', category: 'quality' })),
    documented(createAspect({ id: 'ts' as AspectId, name: 'TS', category: 'typescript' })),
  ];

  it('groups aspects by category in display order and sorts them by name', () => {
    const index = renderAspectIndex(aspects);

    expect(index).toContain('ships 3 audit aspects');
    expect(index.indexOf('## TypeScript {#typescript}')).toBeLessThan(
      index.indexOf('## Code Quality {#quality}'),
    );
    expect(index.indexOf('[Alpha](./alpha)')).toBeLessThan(index.indexOf('[Zeta](./zeta)'));
    expect(index).not.toContain('## Security');
  });

  it('builds one collapsed sidebar group per category with links to the pages', () => {
    const sidebar = buildAspectSidebar(aspects);

    expect(sidebar.map((group) => group.text)).toEqual(['Overview', 'TypeScript', 'Code Quality']);
    expect(sidebar[2]?.items).toEqual([
      { text: 'Alpha', link: '/aspects/alpha' },
      { text: 'Zeta', link: '/aspects/zeta' },
    ]);
  });
});

describe('documentRegisteredAspects', () => {
  const documentedAspects = documentRegisteredAspects(new Map([['sbom', '## Extra']]));
  const pageFor = (id: string): string => {
    const aspect = documentedAspects.find((candidate) => candidate.metadata.id === id);
    if (aspect === undefined) throw new Error(`aspect ${id} is not registered`);
    return renderAspectPage(aspect);
  };

  it('documents every registered aspect, AI-only ones included', () => {
    expect(documentedAspects.map((aspect) => aspect.metadata.id)).toEqual(
      getAvailableAspects({}).map((aspect) => aspect.id),
    );
  });

  it('labels the documentation aspect as optional AI because its static checks run without AI', () => {
    expect(pageFor('documentation')).toContain('| AI | Optional: static analysis always runs');
  });

  it('labels AI-only and AI-required registry entries as required', () => {
    expect(pageFor('naming-analysis')).toContain(
      'only available when an AI provider is configured',
    );
    expect(pageFor('architecture-analysis')).toContain('without an AI provider the aspect skips');
  });

  it('attaches the extension of the matching aspect', () => {
    expect(pageFor('sbom').trimEnd().endsWith('## Extra')).toBe(true);
  });
});

describe('page completeness checks', () => {
  const registry = getAvailableAspects({});

  it('reports registered aspects without a page', () => {
    const pageIds = new Set<string>(registry.slice(1).map((aspect) => aspect.id));

    expect(findMissingAspectPages(registry, pageIds)).toEqual([registry[0]?.id]);
  });

  it('reports nothing when every registered aspect has a page', () => {
    const pageIds = new Set<string>(registry.map((aspect) => aspect.id));

    expect(findMissingAspectPages(registry, pageIds)).toEqual([]);
  });

  it('reports extension files that do not match a registered aspect', () => {
    expect(findOrphanExtensions(registry, ['bundle-budget', 'no-such-aspect'])).toEqual([
      'no-such-aspect',
    ]);
  });

  it('has a label for every category used in the registry', () => {
    for (const aspect of registry) {
      expect(categoryLabels[aspect.category]).toBeTruthy();
    }
  });

  it('describes what invalidates a cached result', () => {
    const page = renderAspectPage(
      documented(createAspect({}), {
        aiMode: 'optional',
        cacheInputs: ['git-head'],
        cacheTtlMs: 24 * 60 * 60 * 1000,
      }),
    );

    expect(page).toContain(
      '| Result caching | Cached between runs; re-runs after a new commit (`HEAD` moved) or a change of AI provider, model or effort; expires after 24 hours |',
    );
    expect(renderAspectPage(documented(createAspect({})))).toContain(
      '| Result caching | Cached between runs |',
    );
  });
});
