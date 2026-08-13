import { describe, it, expect } from 'vitest';

import { I18nReadinessAspect } from './I18nReadinessAspect';
import { type AuditContext } from '../../types';

describe('I18nReadinessAspect', () => {
  const aspect = new I18nReadinessAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => path in fileContentMap,
      getChangedFiles: async () => files,
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('should skip entirely when no i18n setup is detected', async () => {
    const context = mockContext(['src/components/Greeting.tsx'], {
      'package.json': JSON.stringify({ dependencies: {} }),
      'src/components/Greeting.tsx': '<button>Submit Order</button>',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('No i18n setup detected');
  });

  it('should detect hardcoded text, missing keys, unused keys, and locale inconsistency', async () => {
    const context = mockContext(
      ['src/components/Greeting.tsx', 'src/locales/en.json', 'src/locales/fr.json'],
      {
        'package.json': JSON.stringify({ dependencies: { 'react-i18next': '^12.0.0' } }),
        'src/locales/en.json': JSON.stringify({ greeting: 'Hello', farewell: 'Goodbye' }),
        'src/locales/fr.json': JSON.stringify({ greeting: 'Bonjour' }),
        'src/components/Greeting.tsx': [
          "import { useTranslation } from 'react-i18next';",
          '',
          'export function Greeting() {',
          '  const { t } = useTranslation();',
          '  return (',
          '    <div>',
          "      <p>{t('greeting')}</p>",
          '      <button>Submit Order</button>',
          '      <input placeholder="Enter your name" />',
          "      <p>{t('missingKey')}</p>",
          '    </div>',
          '  );',
          '}',
        ].join('\n'),
      },
    );

    const result = await aspect.run(context);

    expect(result.issues.some((issue) => issue.message.includes('Submit Order'))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes('Enter your name'))).toBe(true);
    expect(
      result.issues.some(
        (issue) =>
          issue.message.includes('"missingKey"') && issue.message.includes('missing from locale'),
      ),
    ).toBe(true);
    expect(
      result.issues.some(
        (issue) =>
          issue.message.includes('"farewell"') && issue.message.includes('not referenced in code'),
      ),
    ).toBe(true);
    expect(
      result.issues.some(
        (issue) => issue.message.includes('Locale "fr"') && issue.message.includes('farewell'),
      ),
    ).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes('"greeting"'))).toBe(false);
  });

  it('should not flag text already routed through i18n, or Trans/script content', async () => {
    const context = mockContext(['src/components/Greeting.tsx', 'src/locales/en.json'], {
      'package.json': JSON.stringify({ dependencies: { 'react-i18next': '^12.0.0' } }),
      'src/locales/en.json': JSON.stringify({ greeting: 'Hello' }),
      'src/components/Greeting.tsx': [
        "import { useTranslation, Trans } from 'react-i18next';",
        '',
        'export function Greeting() {',
        '  const { t } = useTranslation();',
        '  return (',
        '    <div>',
        "      <p>{t('greeting')}</p>",
        '      <Trans>Some default fallback copy</Trans>',
        '      <script>const label = "Internal debug label";</script>',
        '    </div>',
        '  );',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should compute correct line numbers for text after a stripped script block', async () => {
    const context = mockContext(['src/components/Greeting.vue', 'src/locales/en.json'], {
      'package.json': JSON.stringify({ dependencies: { 'vue-i18n': '^9.0.0' } }),
      'src/locales/en.json': JSON.stringify({ greeting: 'Hello' }),
      'src/components/Greeting.vue': [
        '<script>',
        'const unused = 1;',
        '</script>',
        '<template>',
        '  <div>',
        '    <button>Real Hardcoded Text</button>',
        '  </div>',
        '</template>',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((candidate) =>
      candidate.message.includes('Real Hardcoded Text'),
    );
    expect(issue).toBeDefined();
    expect(issue?.line).toBe(6);
  });

  it('should not flag text nested inside a Trans subtree, or an Angular i18n-marked element', async () => {
    const context = mockContext(['src/components/Greeting.tsx', 'src/locales/en.json'], {
      'package.json': JSON.stringify({ dependencies: { 'react-i18next': '^12.0.0' } }),
      'src/locales/en.json': JSON.stringify({ greeting: 'Hello' }),
      'src/components/Greeting.tsx': [
        '<Trans>Hello <strong>world</strong></Trans>',
        '<h1 i18n>Already Localized Heading</h1>',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('world'))).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes('Already Localized Heading'))).toBe(
      false,
    );
  });

  it('should report locale inconsistencies in both directions, not just against one baseline', async () => {
    const context = mockContext(['src/locales/en.json', 'src/locales/fr.json'], {
      'package.json': JSON.stringify({ dependencies: { 'react-i18next': '^12.0.0' } }),
      'src/locales/en.json': JSON.stringify({ a: '1', b: '2' }),
      'src/locales/fr.json': JSON.stringify({ a: '1', c: '3' }),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.some(
        (issue) => issue.message.includes('Locale "fr"') && issue.message.includes('"b"'),
      ),
    ).toBe(true);
    expect(
      result.issues.some(
        (issue) => issue.message.includes('Locale "en"') && issue.message.includes('"c"'),
      ),
    ).toBe(true);
  });

  it('should recognize react-intl and Lingui key usage APIs, not just t()-style calls', async () => {
    const context = mockContext(['src/components/Greeting.tsx', 'src/locales/en.json'], {
      'package.json': JSON.stringify({
        dependencies: { 'react-intl': '^6.0.0', lingui: '^4.0.0' },
      }),
      'src/locales/en.json': JSON.stringify({
        'app.greeting': 'Hello',
        'app.farewell': 'Goodbye',
        'app.lingui': 'Hi',
      }),
      'src/components/Greeting.tsx': [
        "import { FormattedMessage } from 'react-intl';",
        '',
        'export function Greeting({ intl }) {',
        '  return (',
        '    <div>',
        '      <FormattedMessage id="app.greeting" defaultMessage="Hello" />',
        "      <p>{intl.formatMessage({ id: 'app.farewell' })}</p>",
        "      <p>{i18n._('app.lingui')}</p>",
        '    </div>',
        '  );',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('"app.greeting"'))).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes('"app.farewell"'))).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes('"app.lingui"'))).toBe(false);
  });

  describe('pull request mode', () => {
    const mockPrContext = (
      files: Array<string>,
      fileContentMap: Record<string, string>,
      diff: string,
    ): AuditContext =>
      ({
        projectRoot: '/test',
        files,
        isPullRequestMode: true,
        readFile: async (path: string) => fileContentMap[path] ?? '',
        fileExists: async (path: string) => path in fileContentMap,
        getChangedFiles: async () => files,
        getDiff: async () => diff,
      }) as unknown as AuditContext;

    it('only reports hardcoded text within changed line ranges, and suppresses unused-key checks', async () => {
      const content = [
        'export function Greeting() {',
        '  return (',
        '    <div>',
        '      <p>Old hardcoded text</p>',
        '      <button>New hardcoded text</button>',
        '    </div>',
        '  );',
        '}',
      ].join('\n');

      const diff = [
        'diff --git a/src/components/Greeting.tsx b/src/components/Greeting.tsx',
        '--- a/src/components/Greeting.tsx',
        '+++ b/src/components/Greeting.tsx',
        '@@ -4,0 +5,1 @@',
        '+      <button>New hardcoded text</button>',
      ].join('\n');

      const context = mockPrContext(
        ['src/components/Greeting.tsx', 'src/locales/en.json'],
        {
          'package.json': JSON.stringify({ dependencies: { 'react-i18next': '^12.0.0' } }),
          'src/locales/en.json': JSON.stringify({ greeting: 'Hello', farewell: 'Goodbye' }),
          'src/components/Greeting.tsx': content,
        },
        diff,
      );

      const result = await aspect.run(context);

      expect(result.issues.some((issue) => issue.message.includes('New hardcoded text'))).toBe(
        true,
      );
      expect(result.issues.some((issue) => issue.message.includes('Old hardcoded text'))).toBe(
        false,
      );
      expect(result.issues.some((issue) => issue.message.includes('not referenced in code'))).toBe(
        false,
      );
    });
  });
});
