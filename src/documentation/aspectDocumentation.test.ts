import { describe, expect, it } from 'vitest';

import {
  type DocumentedAspect,
  buildAspectSidebar,
  categoryLabels,
  describeRelevance,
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
  extension: undefined,
  ...overrides,
});

describe('describeRelevance', () => {
  it('returns undefined for aspects without a relevance predicate', () => {
    expect(describeRelevance(undefined)).toBeUndefined();
  });

  it('names the single profile flag that enables the aspect', () => {
    expect(describeRelevance((profile) => profile.hasReact)).toBe(
      'Runs only when the project uses React.',
    );
  });

  it('lists every flag of an or-predicate', () => {
    expect(describeRelevance((profile) => profile.hasServer || profile.hasDocker)).toBe(
      'Runs only when the project uses a server / backend or Docker.',
    );
  });

  it('falls back to a generic sentence when no single flag enables the aspect', () => {
    expect(describeRelevance((profile) => profile.hasReact && profile.hasTypeScript)).toBe(
      'Runs only when the detected project profile matches.',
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
    expect(page).toContain('Runs only when the project uses a server / backend.');
    expect(page).toContain('Yes — runs on changed files in `review-pr`');
    expect(page).toContain('Optional: static analysis always runs');
    expect(page).toContain('| Requires Docker | Yes |');
    expect(page).toContain('| Result caching | Always re-runs |');
    expect(page).toContain('| Default weight | 2 (Security category weight) |');
    expect(page).toContain('"example-aspect": 600000');
    expect(page).toContain('DISABLED_ASPECTS=example-aspect');
  });

  it('marks AI-only aspects as requiring AI', () => {
    const page = renderAspectPage(documented(createAspect(), { isAiOnly: true }));

    expect(page).toContain('Required: the aspect only runs when an AI provider is configured.');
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
});
