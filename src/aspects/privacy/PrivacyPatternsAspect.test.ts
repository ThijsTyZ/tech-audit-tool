import { describe, it, expect } from 'vitest';

import { PrivacyPatternsAspect } from './PrivacyPatternsAspect';
import { type AuditContext } from '../../types';

describe('PrivacyPatternsAspect', () => {
  const aspect = new PrivacyPatternsAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('should return score 100 for clean files', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'const greeting = "hello world";',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect PII in console.log', async () => {
    const context = mockContext(['src/user.ts'], {
      'src/user.ts': 'console.log("User email:", email);',
    });
    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.message.includes('PII in console.log'))).toBe(true);
  });

  it('should not take log text that mentions an e-mail for logged PII', async () => {
    const context = mockContext(['src/notify.ts'], {
      'src/notify.ts': "console.info('Password reset email sent', { userId });",
    });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should detect PII interpolated into an error message', async () => {
    const context = mockContext(['src/account.ts'], {
      // eslint-disable-next-line no-template-curly-in-string
      'src/account.ts': 'throw new Error(`Weak password for ${account.email}`);',
    });
    const result = await aspect.run(context);
    expect(result.issues.map((issue) => issue.message)).toEqual(['PII in error messages detected']);
  });

  it('should detect PII interpolated into a quoted part of a template literal', async () => {
    const context = mockContext(['src/account.ts'], {
      // eslint-disable-next-line no-template-curly-in-string
      'src/account.ts': 'console.log(`Email: "${account.email}"`);',
    });
    const result = await aspect.run(context);
    expect(result.issues.map((issue) => issue.message)).toEqual(['PII in console.log detected']);
  });

  it('should detect PII read through a computed property name', async () => {
    const context = mockContext(['src/account.ts'], {
      'src/account.ts': [
        'console.log(account["email"]);',
        "throw new Error(account['password']);",
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.map((issue) => issue.message)).toEqual([
      'PII in console.log detected',
      'PII in error messages detected',
    ]);
  });

  it('should not flag an error message that only names a field', async () => {
    const context = mockContext(['src/account.ts'], {
      'src/account.ts': "throw new Error('Invalid email address');",
    });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should not flag tracking and cookies gated on consent', async () => {
    const context = mockContext(['src/analytics.ts'], {
      'src/analytics.ts': [
        "if (hasConsent('analytics')) {",
        "  gtag('event', 'sign_up');",
        "  document.cookie = 'returning=1';",
        '}',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should not flag tracking guarded inline or by an early return', async () => {
    const context = mockContext(['src/analytics.ts'], {
      'src/analytics.ts': [
        "hasConsent('analytics') && gtag('event', 'view');",
        "if (hasConsent('analytics')) fbq('track', 'Lead');",
        'function track() {',
        "  if (!hasConsent('analytics')) return;",
        "  mixpanel.track('signup');",
        '}',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should flag tracking that only sits near a mention of consent', async () => {
    const context = mockContext(['src/analytics.ts'], {
      'src/analytics.ts': [
        "import { hasConsent } from './consent';",
        '// consent is handled elsewhere',
        'const consent = false;',
        "gtag('event', 'view');",
        "if (hasConsent('analytics')) {",
        "  gtag('event', 'sign_up');",
        '}',
        "document.cookie = 'returning=1';",
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.map((issue) => issue.line)).toEqual([4, 8]);
  });

  it('should detect sensitive data in localStorage', async () => {
    const context = mockContext(['src/auth.ts'], {
      'src/auth.ts': "localStorage.setItem('user', JSON.stringify(userData));",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('localStorage'))).toBe(true);
  });

  it('should detect tracking without consent', async () => {
    const context = mockContext(['src/analytics.ts'], {
      'src/analytics.ts': "ga('send', 'pageview');",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Tracking without consent'))).toBe(
      true,
    );
  });

  it('should detect cookie set without consent', async () => {
    const context = mockContext(['src/tracking.ts'], {
      'src/tracking.ts': "document.cookie = 'tracking_id=abc123';",
    });
    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('Cookie set without consent')),
    ).toBe(true);
  });

  it('should not flag comments as issues', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': '// console.log("User email:", email);',
    });
    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });
});
