import { describe, it, expect } from 'vitest';

import { ComponentApiDesignQualityAspect } from './ComponentApiDesignQualityAspect';
import { type AuditContext } from '../../types';
import { buildProjectGraph } from '../../utils/projectGraph';

describe('ComponentApiDesignQualityAspect', () => {
  const aspect = new ComponentApiDesignQualityAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    isPullRequestMode = false,
  ): AuditContext => {
    const context = {
      projectRoot: '/test',
      files,
      isPullRequestMode,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => Boolean(fileContentMap[filePath]),
      getChangedFiles: async () => files,
      getDiff: async () => '',
    } as unknown as AuditContext;
    return {
      ...context,
      getProjectGraph: async () => buildProjectGraph(context),
    };
  };

  it('returns score 100 and skips when no component files are present', async () => {
    const context = mockContext(['src/index.ts'], {
      'src/index.ts': 'export const value = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('skipping');
  });

  describe('wide prop surface', () => {
    it('flags a component with more than 8 destructured props', async () => {
      const context = mockContext(['src/Widget.tsx'], {
        'src/Widget.tsx': `
          interface WidgetProps {
            a: string;
            b: string;
            c: string;
            d: string;
            e: string;
            f: string;
            g: string;
            h: string;
            i: string;
          }
          export const Widget = ({ a, b, c, d, e, f, g, h, i }: WidgetProps) => <div>{a}{b}{c}{d}{e}{f}{g}{h}{i}</div>;
        `,
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('has 9 props'));
      expect(issue).toBeDefined();
      expect(issue?.filePath).toBe('src/Widget.tsx');
    });

    it('does not flag a component with a reasonable number of props', async () => {
      const context = mockContext(['src/Widget.tsx'], {
        'src/Widget.tsx':
          'export const Widget = ({ label, value }: { label: string; value: string }) => <div>{label}{value}</div>;',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('props'))).toBeUndefined();
    });

    it('flags a function-declaration component with a wide props type', async () => {
      const context = mockContext(['src/Widget.tsx'], {
        'src/Widget.tsx': `
          interface WidgetProps {
            a: string; b: string; c: string; d: string; e: string;
            f: string; g: string; h: string; i: string;
          }
          export function Widget(props: WidgetProps) {
            return <div>{props.a}</div>;
          }
        `,
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('has 9 props'));
      expect(issue).toBeDefined();
    });

    it('flags a function-declaration component whose props type is imported from another file', async () => {
      const context = mockContext(['src/Widget.tsx', 'src/types.ts'], {
        'src/types.ts': `
          export interface WidgetProps {
            a: string; b: string; c: string; d: string; e: string;
            f: string; g: string; h: string; i: string;
          }
        `,
        'src/Widget.tsx': `
          import { WidgetProps } from './types';
          export function Widget(props: WidgetProps) {
            return <div>{props.a}</div>;
          }
        `,
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) => foundIssue.message.includes('has 9 props'));
      expect(issue).toBeDefined();
      expect(issue?.filePath).toBe('src/Widget.tsx');
    });
  });

  describe('boolean-prop explosion', () => {
    it('flags a component with 4 or more boolean props', async () => {
      const context = mockContext(['src/Button.tsx'], {
        'src/Button.tsx': `
          interface ButtonProps {
            isPrimary: boolean;
            isDisabled: boolean;
            isLoading: boolean;
            isRounded: boolean;
          }
          export const Button = ({ isPrimary, isDisabled, isLoading, isRounded }: ButtonProps) =>
            <button>{isPrimary}{isDisabled}{isLoading}{isRounded}</button>;
        `,
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) =>
        foundIssue.message.includes('boolean props'),
      );
      expect(issue).toBeDefined();
      expect(issue?.message).toContain('isPrimary');
    });

    it('does not flag a component with fewer than 4 boolean props', async () => {
      const context = mockContext(['src/Button.tsx'], {
        'src/Button.tsx': `
          interface ButtonProps {
            isPrimary: boolean;
            isDisabled: boolean;
            label: string;
          }
          export const Button = ({ isPrimary, isDisabled, label }: ButtonProps) =>
            <button>{isPrimary}{isDisabled}{label}</button>;
        `,
      });

      const result = await aspect.run(context);
      expect(
        result.issues.find((issue) => issue.message.includes('boolean props')),
      ).toBeUndefined();
    });

    it('treats an optional boolean prop as boolean-shaped', async () => {
      const context = mockContext(['src/Button.tsx'], {
        'src/Button.tsx': `
          interface ButtonProps {
            isPrimary?: boolean;
            isDisabled?: boolean;
            isLoading?: boolean;
            isRounded?: boolean;
          }
          export const Button = ({ isPrimary, isDisabled, isLoading, isRounded }: ButtonProps) =>
            <button>{isPrimary}{isDisabled}{isLoading}{isRounded}</button>;
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('boolean props'))).toBeDefined();
    });

    it('falls back to naming convention for untyped JS boolean props', async () => {
      const context = mockContext(['src/Button.jsx'], {
        'src/Button.jsx':
          'export const Button = ({ isPrimary, isDisabled, isLoading, isRounded }) => <button>{isPrimary}{isDisabled}{isLoading}{isRounded}</button>;',
      });

      const result = await aspect.run(context);
      expect(result.issues.find((issue) => issue.message.includes('boolean props'))).toBeDefined();
    });
  });

  describe('prop drilling', () => {
    it('flags a prop forwarded unchanged through several intermediate components', async () => {
      const context = mockContext(
        ['src/Page.tsx', 'src/Section.tsx', 'src/Panel.tsx', 'src/Label.tsx'],
        {
          'src/Page.tsx': `
            import { Section } from './Section';
            export const Page = ({ title }: { title: string }) => <Section title={title} />;
          `,
          'src/Section.tsx': `
            import { Panel } from './Panel';
            export const Section = ({ title }: { title: string }) => <Panel title={title} />;
          `,
          'src/Panel.tsx': `
            import { Label } from './Label';
            export const Panel = ({ title }: { title: string }) => <Label title={title} />;
          `,
          'src/Label.tsx': `
            export const Label = ({ title }: { title: string }) => <span>{title}</span>;
          `,
        },
      );

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) =>
        foundIssue.message.includes('drilled unchanged'),
      );
      expect(issue).toBeDefined();
      expect(issue?.message).toContain('Page -> Section -> Panel');
    });

    it('does not flag a prop only forwarded one level', async () => {
      const context = mockContext(['src/Page.tsx', 'src/Label.tsx'], {
        'src/Page.tsx': `
          import { Label } from './Label';
          export const Page = ({ title }: { title: string }) => <Label title={title} />;
        `,
        'src/Label.tsx': `
          export const Label = ({ title }: { title: string }) => <span>{title}</span>;
        `,
      });

      const result = await aspect.run(context);
      expect(
        result.issues.find((issue) => issue.message.includes('drilled unchanged')),
      ).toBeUndefined();
    });

    it('detects a forwarding chain using props.property member access for non-destructured components', async () => {
      const context = mockContext(
        ['src/Page.tsx', 'src/Section.tsx', 'src/Panel.tsx', 'src/Label.tsx'],
        {
          'src/Page.tsx': `
            import { Section } from './Section';
            export function Page(props: { title: string }) {
              return <Section title={props.title} />;
            }
          `,
          'src/Section.tsx': `
            import { Panel } from './Panel';
            export function Section(props: { title: string }) {
              return <Panel title={props.title} />;
            }
          `,
          'src/Panel.tsx': `
            import { Label } from './Label';
            export function Panel(props: { title: string }) {
              return <Label title={props.title} />;
            }
          `,
          'src/Label.tsx': `
            export const Label = ({ title }: { title: string }) => <span>{title}</span>;
          `,
        },
      );

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) =>
        foundIssue.message.includes('drilled unchanged'),
      );
      expect(issue).toBeDefined();
      expect(issue?.message).toContain('Page -> Section -> Panel');
    });

    it('follows a forwarding chain through a default-exported and an aliased-imported component', async () => {
      const context = mockContext(
        ['src/Page.tsx', 'src/Section.tsx', 'src/Panel.tsx', 'src/Label.tsx'],
        {
          // Default export, imported under its own name.
          'src/Page.tsx': `
            import Section from './Section';
            export const Page = ({ title }: { title: string }) => <Section title={title} />;
          `,
          'src/Section.tsx': `
            import { Panel as UiPanel } from './Panel';
            const Section = ({ title }: { title: string }) => <UiPanel title={title} />;
            export default Section;
          `,
          // Named export, imported under an alias.
          'src/Panel.tsx': `
            import { Label } from './Label';
            export const Panel = ({ title }: { title: string }) => <Label title={title} />;
          `,
          'src/Label.tsx': `
            export const Label = ({ title }: { title: string }) => <span>{title}</span>;
          `,
        },
      );

      const result = await aspect.run(context);
      const issue = result.issues.find((foundIssue) =>
        foundIssue.message.includes('drilled unchanged'),
      );
      expect(issue).toBeDefined();
      expect(issue?.message).toContain('Page -> Section -> Panel');
    });

    it('does not run prop-drilling detection in PR mode', async () => {
      const context = mockContext(
        ['src/Page.tsx', 'src/Section.tsx', 'src/Panel.tsx', 'src/Label.tsx'],
        {
          'src/Page.tsx': `
            import { Section } from './Section';
            export const Page = ({ title }: { title: string }) => <Section title={title} />;
          `,
          'src/Section.tsx': `
            import { Panel } from './Panel';
            export const Section = ({ title }: { title: string }) => <Panel title={title} />;
          `,
          'src/Panel.tsx': `
            import { Label } from './Label';
            export const Panel = ({ title }: { title: string }) => <Label title={title} />;
          `,
          'src/Label.tsx': `
            export const Label = ({ title }: { title: string }) => <span>{title}</span>;
          `,
        },
        true,
      );

      const result = await aspect.run(context);
      expect(
        result.issues.find((issue) => issue.message.includes('drilled unchanged')),
      ).toBeUndefined();
    });
  });

  it('returns a clean result for a well-designed component', async () => {
    const context = mockContext(['src/Widget.tsx'], {
      'src/Widget.tsx':
        'export const Widget = ({ label }: { label: string }) => <div>{label}</div>;',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });

  describe('pull request mode', () => {
    it('only reports issues within the changed line ranges', async () => {
      const wideComponentContent = `
        interface WidgetProps {
          a: string; b: string; c: string; d: string; e: string;
          f: string; g: string; h: string; i: string;
        }
        export const Widget = ({ a, b, c, d, e, f, g, h, i }: WidgetProps) => <div>{a}</div>;
        export const Small = ({ label }: { label: string }) => <div>{label}</div>;
      `;

      const diff = [
        'diff --git a/src/Widget.tsx b/src/Widget.tsx',
        '--- a/src/Widget.tsx',
        '+++ b/src/Widget.tsx',
        '@@ -1,1 +1,7 @@',
        '+interface WidgetProps {',
        '+  a: string; b: string; c: string; d: string; e: string;',
        '+  f: string; g: string; h: string; i: string;',
        '+}',
        '+export const Widget = ({ a, b, c, d, e, f, g, h, i }: WidgetProps) => <div>{a}</div>;',
        '+export const Small = ({ label }: { label: string }) => <div>{label}</div>;',
      ].join('\n');

      const baseContext = mockContext(
        ['src/Widget.tsx'],
        { 'src/Widget.tsx': wideComponentContent },
        true,
      );
      const context: AuditContext = { ...baseContext, getDiff: async () => diff };

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('has 9 props'))).toBe(true);
    });

    it('flags a component when only the props interface member line (not the component declaration line) is touched by the diff', async () => {
      const widgetContent = [
        'interface WidgetProps {',
        '  a: string;',
        '  b: string;',
        '  c: string;',
        '  d: string;',
        '  e: string;',
        '  f: string;',
        '  g: string;',
        '  h: string;',
        '  i: string;',
        '}',
        'export function Widget(props: WidgetProps) {',
        '  return <div>{props.a}</div>;',
        '}',
      ].join('\n');

      // Only the newly-added `i` member is part of the diff — the component's
      // own declaration line (`export function Widget...`) is unchanged context.
      const diff = [
        'diff --git a/src/Widget.tsx b/src/Widget.tsx',
        '--- a/src/Widget.tsx',
        '+++ b/src/Widget.tsx',
        '@@ -8,6 +8,7 @@',
        '   g: string;',
        '   h: string;',
        '+  i: string;',
        ' }',
        ' export function Widget(props: WidgetProps) {',
        '   return <div>{props.a}</div>;',
        ' }',
      ].join('\n');

      const baseContext = mockContext(
        ['src/Widget.tsx'],
        { 'src/Widget.tsx': widgetContent },
        true,
      );
      const context: AuditContext = { ...baseContext, getDiff: async () => diff };

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('has 9 props'))).toBe(true);
    });
  });
});
