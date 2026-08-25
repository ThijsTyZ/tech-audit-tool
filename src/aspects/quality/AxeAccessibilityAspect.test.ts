import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

import { AxeAccessibilityAspect } from './AxeAccessibilityAspect';
import { type AuditContext } from '../../types';
import * as dockerUtilities from '../../utils/docker';

vi.mock('../../utils/docker', () => ({
  ensureDockerImage: vi.fn(),
  runDockerContainer: vi.fn(),
}));

function mockAxeOutput(
  fragmentId: string,
  violations: ReadonlyArray<Record<string, unknown>>,
): string {
  return JSON.stringify([{ id: fragmentId, violations }]);
}

const imageAltViolation = {
  id: 'image-alt',
  impact: 'critical',
  description: 'Ensures <img> elements have alternate text',
  help: 'Images must have alternate text',
  helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/image-alt',
  tags: ['wcag2a', 'wcag111', 'cat.text-alternatives'],
  nodes: [{ target: ['img'], html: '<img src="logo.png">', failureSummary: 'Fix: add alt' }],
};

describe('AxeAccessibilityAspect', () => {
  const aspect = new AxeAccessibilityAspect();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    overrides: Partial<AuditContext> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => Boolean(fileContentMap[filePath]),
      getChangedFiles: async () => [],
      ...overrides,
    }) as unknown as AuditContext;

  it('skips with a perfect score when no markup is found', async () => {
    const context = mockContext(['/test/src/index.ts'], {
      '/test/src/index.ts': 'export const value = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('No HTML/Vue/JSX markup found');
    expect(dockerUtilities.runDockerContainer).not.toHaveBeenCalled();
  });

  it('reports a violation found in a plain HTML file with high confidence', async () => {
    const context = mockContext(['/test/public/index.html'], {
      '/test/public/index.html': '<img src="logo.png">',
    });

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      mockAxeOutput('public/index.html', [imageAltViolation]),
    );

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    const issue = result.issues[0];
    expect(issue?.message).toContain('image-alt');
    expect(issue?.severity).toBe('critical');
    expect(issue?.confidence).toBe('high');
    expect(issue?.filePath).toBe('public/index.html');
  });

  it('extracts a Vue <template> block and reports a violation with medium confidence', async () => {
    const vueSfc = [
      '<template>',
      '  <img src="logo.png">',
      '</template>',
      '<script>',
      'export default {};',
      '</script>',
    ].join('\n');

    const context = mockContext(['/test/src/App.vue'], {
      '/test/src/App.vue': vueSfc,
    });

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      mockAxeOutput('src/App.vue', [imageAltViolation]),
    );

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.confidence).toBe('medium');
    expect(result.issues[0]?.line).toBe(1);
  });

  it('extracts JSX from a .tsx component and normalizes className/self-closing tags', async () => {
    const componentTsx = [
      'export function Logo() {',
      '  return (',
      '    <div className="wrapper">',
      '      <img src="logo.png" />',
      '    </div>',
      '  );',
      '}',
    ].join('\n');

    const context = mockContext(['/test/src/Logo.tsx'], {
      '/test/src/Logo.tsx': componentTsx,
    });

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      mockAxeOutput('src/Logo.tsx#0', [imageAltViolation]),
    );

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.filePath).toBe('src/Logo.tsx');
    expect(result.issues[0]?.confidence).toBe('medium');

    const sentPayload = (dockerUtilities.runDockerContainer as Mock).mock.calls[0]?.[2] as Record<
      string,
      string
    >;
    const fragments = JSON.parse(sentPayload['AXE_FRAGMENTS_JSON'] ?? '[]') as Array<{
      id: string;
      html: string;
    }>;
    expect(fragments).toHaveLength(1);
    expect(fragments[0]?.html).toContain('class="wrapper"');
    expect(fragments[0]?.html).not.toContain('className');
    expect(fragments[0]?.html).toContain('<img src="logo.png"');
    expect(fragments[0]?.html).toContain('</img>');
    expect(fragments[0]?.html).not.toContain('/>');
  });

  it('reports no issues when axe finds nothing', async () => {
    const context = mockContext(['/test/public/index.html'], {
      '/test/public/index.html': '<img src="logo.png" alt="Logo">',
    });

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      mockAxeOutput('public/index.html', []),
    );

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('in PR mode, suppresses violations in files the PR did not change', async () => {
    const context = mockContext(
      ['/test/public/index.html'],
      { '/test/public/index.html': '<img src="logo.png">' },
      {
        isPullRequestMode: true,
        getChangedFiles: async () => ['/test/README.md'],
      },
    );

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      mockAxeOutput('public/index.html', [imageAltViolation]),
    );

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('in PR mode, keeps violations in files the PR did change', async () => {
    const context = mockContext(
      ['/test/public/index.html'],
      { '/test/public/index.html': '<img src="logo.png">' },
      {
        isPullRequestMode: true,
        getChangedFiles: async () => ['/test/public/index.html'],
      },
    );

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      mockAxeOutput('public/index.html', [imageAltViolation]),
    );

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
  });

  it('returns a failure result when the Docker run throws', async () => {
    const context = mockContext(['/test/public/index.html'], {
      '/test/public/index.html': '<img src="logo.png">',
    });

    (dockerUtilities.runDockerContainer as Mock).mockImplementation(() => {
      throw new Error('Docker is not installed');
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.summary).toContain('Failed to run axe-core');
  });
});
