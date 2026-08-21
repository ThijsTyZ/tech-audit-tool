import { describe, it, expect } from 'vitest';

import { CssStylingQualityAspect } from './CssStylingQualityAspect';
import { type AuditContext } from '../../types';

describe('CssStylingQualityAspect', () => {
  const aspect = new CssStylingQualityAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => Boolean(fileContentMap[filePath]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('returns score 100 and skips when no CSS/styling files are present', async () => {
    const context = mockContext(['src/index.ts'], {
      'src/index.ts': 'export const value = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('skipping');
  });

  describe('!important overuse', () => {
    it('flags !important usage in a CSS file', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '.title {\n  color: red !important;\n}\n',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('!important'));
      expect(issue).toBeDefined();
      expect(issue?.filePath).toBe('src/styles.css');
      expect(issue?.line).toBe(2);
    });

    it('does not flag a CSS file with no !important usage', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '.title {\n  color: red;\n}\n',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('!important'))).toBeUndefined();
    });

    it('flags !important regardless of casing', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '.title {\n  color: red !IMPORTANT;\n}\n',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('!important'))).toBeDefined();
    });

    it('does not flag !important that only appears inside a comment', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '/* avoid !important and z-index: 9999; */\n.title {\n  color: red;\n}\n',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('!important'))).toBeUndefined();
      expect(result.issues.find((issue) => issue.message.includes('z-index'))).toBeUndefined();
    });
  });

  describe('inline styles', () => {
    it('flags an inline style object in a TSX file', async () => {
      const context = mockContext(['src/styles.css', 'src/Widget.tsx'], {
        'src/styles.css': '.widget {\n  color: blue;\n}\n',
        'src/Widget.tsx': 'export const Widget = () => <div style={{ color: "red" }} />;',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('Inline style'));
      expect(issue).toBeDefined();
      expect(issue?.filePath).toBe('src/Widget.tsx');
    });

    it('flags an inline style attribute in an HTML file', async () => {
      const context = mockContext(['src/styles.css', 'src/index.html'], {
        'src/styles.css': '.widget {\n  color: blue;\n}\n',
        'src/index.html': '<div style="color: red;"></div>',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('Inline style'));
      expect(issue).toBeDefined();
      expect(issue?.filePath).toBe('src/index.html');
    });

    it('does not flag a component that only uses className', async () => {
      const context = mockContext(['src/styles.css', 'src/Widget.tsx'], {
        'src/styles.css': '.widget {\n  color: blue;\n}\n',
        'src/Widget.tsx': 'export const Widget = () => <div className="widget">{"content"}</div>;',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('Inline style'))).toBeUndefined();
    });

    it('still checks markup files for inline styles when the project has no CSS files', async () => {
      const context = mockContext(['src/Widget.tsx'], {
        'src/Widget.tsx': 'export const Widget = () => <div style={{ color: "red" }} />;',
      });

      const result = await aspect.run(context);
      expect(result.summary).not.toContain('skipping');
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('Inline style'));
      expect(issue).toBeDefined();
    });
  });

  describe('likely-dead CSS', () => {
    it('flags a class selector never referenced anywhere else in the project', async () => {
      const context = mockContext(['src/styles.css', 'src/Widget.tsx'], {
        'src/styles.css': '.orphan-class {\n  color: blue;\n}\n',
        'src/Widget.tsx': 'export const Widget = () => <div className="widget">{"x"}</div>;',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('orphan-class'));
      expect(issue).toBeDefined();
      expect(issue?.filePath).toBe('src/styles.css');
    });

    it('does not flag a class selector that is used in a component', async () => {
      const context = mockContext(['src/styles.css', 'src/Widget.tsx'], {
        'src/styles.css': '.widget {\n  color: blue;\n}\n',
        'src/Widget.tsx': 'export const Widget = () => <div className="widget">{"x"}</div>;',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('widget'))).toBeUndefined();
    });

    it('does not flag a class selector used via a CSS module property access', async () => {
      const context = mockContext(['src/Widget.module.css', 'src/Widget.tsx'], {
        'src/Widget.module.css': '.title {\n  color: blue;\n}\n',
        'src/Widget.tsx':
          "import styles from './Widget.module.css';\nexport const Widget = () => <div className={styles.title} />;",
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('title'))).toBeUndefined();
    });

    it('flags both parts of a compound selector as dead when unused', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '.foo.bar {\n  color: red;\n}\n',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('".foo"'))).toBeDefined();
      expect(result.issues.find((issue) => issue.message.includes('".bar"'))).toBeDefined();
    });

    it('does not flag a class referenced only from a plain script file', async () => {
      const context = mockContext(['src/styles.css', 'src/theme.ts'], {
        'src/styles.css': '.highlight {\n  color: yellow;\n}\n',
        'src/theme.ts': "export const highlightClassName = 'highlight';",
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('highlight'))).toBeUndefined();
    });

    it('does not flag a selector defined only inside a comment as dead', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '/* .legacy { color: red; } */\n.widget {\n  color: blue;\n}\n',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('legacy'))).toBeUndefined();
    });
  });

  describe('z-index sprawl / magic values', () => {
    it('flags a raw numeric z-index value', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '.modal {\n  z-index: 42;\n}\n',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('z-index'));
      expect(issue).toBeDefined();
      expect(issue?.filePath).toBe('src/styles.css');
    });

    it('flags an extreme z-index value with a higher severity', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '.modal {\n  z-index: 999999;\n}\n',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('Extreme'));
      expect(issue).toBeDefined();
      expect(issue?.severity).toBe('medium');
    });

    it('does not flag a z-index value backed by a CSS variable', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '.modal {\n  z-index: var(--z-modal);\n}\n',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('z-index'))).toBeUndefined();
    });

    it('reports z-index sprawl once more than three distinct raw values are used', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': [
          '.a { z-index: 1; }',
          '.b { z-index: 2; }',
          '.c { z-index: 3; }',
          '.d { z-index: 4; }',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) =>
        foundIssue.message.includes('different raw z-index values'),
      );
      expect(issue).toBeDefined();
    });

    it('flags a z-index value immediately followed by !important', async () => {
      const context = mockContext(['src/styles.css'], {
        'src/styles.css': '.modal { z-index: 999 !important; }',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('z-index'))).toBeDefined();
      expect(result.issues.find((issue) => issue.message.includes('!important'))).toBeDefined();
    });

    it('flags a z-index value in Sass indentation syntax with no semicolon', async () => {
      const context = mockContext(['src/styles.sass'], {
        'src/styles.sass': '.modal\n  z-index: 42\n  color: red\n',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('z-index'));
      expect(issue).toBeDefined();
      expect(issue?.line).toBe(2);
    });
  });

  it('returns a clean result for a well-hygienic stylesheet and component', async () => {
    const context = mockContext(['src/styles.css', 'src/Widget.tsx'], {
      'src/styles.css': '.widget {\n  color: blue;\n  z-index: var(--z-widget);\n}\n',
      'src/Widget.tsx': 'export const Widget = () => <div className="widget">{"x"}</div>;',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });

  describe('pull request mode', () => {
    const mockPrContext = (
      files: Array<string>,
      fileContentMap: Record<string, string>,
      diff: string,
    ): AuditContext =>
      ({
        projectRoot: '/test',
        files: Object.keys(fileContentMap),
        isPullRequestMode: true,
        readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
        fileExists: async () => false,
        getChangedFiles: async () => files,
        getDiff: async () => diff,
      }) as unknown as AuditContext;

    it('only reports per-line issues within the changed line ranges', async () => {
      // `.b`'s !important is pre-existing (unchanged context), so this proves
      // diff scoping actually filters rather than reporting every match in
      // the file — the test would still pass with a length-1 assertion even
      // without scoping if only one !important existed at all.
      const cssContent = [
        '.a {',
        '  color: red !important;',
        '}',
        '.b {',
        '  color: blue !important;',
        '}',
      ].join('\n');

      const diff = [
        'diff --git a/src/styles.css b/src/styles.css',
        '--- a/src/styles.css',
        '+++ b/src/styles.css',
        '@@ -1,6 +1,6 @@',
        ' .a {',
        '-  color: red;',
        '+  color: red !important;',
        ' }',
        ' .b {',
        '   color: blue !important;',
        ' }',
      ].join('\n');

      const context = mockPrContext(['src/styles.css'], { 'src/styles.css': cssContent }, diff);

      const result = await aspect.run(context);
      const importantIssues = result.issues.filter((issue) => issue.message.includes('!important'));
      expect(importantIssues).toHaveLength(1);
      expect(importantIssues[0]?.line).toBe(2);
    });

    it('does not run the holistic dead-CSS or z-index sprawl checks in PR mode', async () => {
      // This fixture is deliberately built to trigger both holistic checks
      // outside PR mode, so this test proves they're suppressed here.
      const cssContent = [
        '.orphan { color: red; }',
        '.a { z-index: 1; }',
        '.b { z-index: 2; }',
        '.c { z-index: 3; }',
        '.d { z-index: 4; }',
      ].join('\n');
      const diff = [
        'diff --git a/src/styles.css b/src/styles.css',
        '--- a/src/styles.css',
        '+++ b/src/styles.css',
        '@@ -0,0 +1,5 @@',
        '+.orphan { color: red; }',
        '+.a { z-index: 1; }',
        '+.b { z-index: 2; }',
        '+.c { z-index: 3; }',
        '+.d { z-index: 4; }',
      ].join('\n');

      const context = mockPrContext(['src/styles.css'], { 'src/styles.css': cssContent }, diff);

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('likely dead'))).toBeUndefined();
      expect(
        result.issues.find((issue) => issue.message.includes('different raw z-index values')),
      ).toBeUndefined();
    });
  });
});
