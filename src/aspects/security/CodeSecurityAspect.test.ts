import { describe, it, expect } from 'vitest';

import { CodeSecurityAspect } from './CodeSecurityAspect';
import { type AuditContext } from '../../types';

describe('CodeSecurityAspect', () => {
  const aspect = new CodeSecurityAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPrMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('should detect exec() with string interpolation', async () => {
    const context = mockContext(['src/utils.ts'], {
      // eslint-disable-next-line no-template-curly-in-string
      'src/utils.ts': 'exec(`open ${filePath}`);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('exec() with string interpolation');
  });

  it('should detect exec() with variable argument', async () => {
    const context = mockContext(['src/runner.ts'], {
      'src/runner.ts': 'exec(command)',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.message.includes('exec()'))).toBe(true);
  });

  it('should detect eval() usage', async () => {
    const context = mockContext(['src/dynamic.ts'], {
      'src/dynamic.ts': 'const result = eval(code);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('eval()'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('critical');
  });

  it('should detect Function() constructor', async () => {
    const context = mockContext(['src/dynamic.ts'], {
      'src/dynamic.ts': 'const fn = new Function("return 1");',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('Function() constructor');
  });

  it('should detect innerHTML assignment', async () => {
    const context = mockContext(['src/dom.ts'], {
      'src/dom.ts': 'element.innerHTML = userInput;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('innerHTML');
  });

  it('should detect innerHTML += mutation', async () => {
    const context = mockContext(['src/dom.ts'], {
      'src/dom.ts': 'element.innerHTML += userInput;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('innerHTML');
  });

  it('should detect outerHTML += mutation', async () => {
    const context = mockContext(['src/dom.ts'], {
      'src/dom.ts': 'element.outerHTML += userInput;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('outerHTML');
  });

  it('should detect document.write()', async () => {
    const context = mockContext(['src/legacy.ts'], {
      'src/legacy.ts': 'document.write("<script>alert(1)</script>");',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('document.write()');
  });

  it('should detect unparameterized SQL queries', async () => {
    const context = mockContext(['src/db.ts'], {
      // eslint-disable-next-line no-template-curly-in-string
      'src/db.ts': 'db.query(`SELECT * FROM users WHERE id = ${userId}`);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('SQL query');
  });

  it('should detect weak crypto algorithms', async () => {
    const context = mockContext(['src/hash.ts'], {
      'src/hash.ts': "const hash = crypto.createHash('md5');",
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('MD5 or SHA1');
  });

  it('should detect disabled TLS validation', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': "process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';",
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('TLS');
  });

  it('should detect rejectUnauthorized: false', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': 'const agent = new https.Agent({ rejectUnauthorized: false });',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('TLS');
  });

  it('should detect child_process.exec() with string interpolation', async () => {
    const context = mockContext(['src/runner.ts'], {
      // eslint-disable-next-line no-template-curly-in-string
      'src/runner.ts': 'child_process.exec(`ls ${dir}`)',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.message.includes('child_process.exec()'))).toBe(
      true,
    );
  });

  it('should detect childProcess.exec() with variable argument', async () => {
    const context = mockContext(['src/runner.ts'], {
      'src/runner.ts': 'childProcess.exec(command)',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.message.includes('child_process.exec()'))).toBe(
      true,
    );
  });

  it('should detect child_process.exec() with a literal string argument', async () => {
    const context = mockContext(['src/runner.ts'], {
      'src/runner.ts': "child_process.exec('ls -la')",
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.message.includes('child_process.exec()'))).toBe(
      true,
    );
  });

  it('should not flag RegExp.prototype.exec() calls', async () => {
    const context = mockContext(['src/parser.ts'], {
      'src/parser.ts': [
        'const match = pattern.exec(line);',
        'const result = regex.exec(input);',
        'severityFunctionPattern.exec(line);',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should still flag standalone exec() with variable argument', async () => {
    const context = mockContext(['src/runner.ts'], {
      'src/runner.ts': 'exec(command)',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.message.includes('exec()'))).toBe(true);
  });

  it('should not flag pattern definition lines with safe literal values', async () => {
    const context = mockContext(['src/security.ts'], {
      'src/security.ts': [
        String.raw`    regex: /\beval\s*\(/,`,
        "    name: 'eval() usage',",
        "    recommendation: 'Never use eval() because it is dangerous.',",
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should flag property lines with function call values', async () => {
    const context = mockContext(['src/model.ts'], {
      'src/model.ts': '    name: eval(dynamicInput),',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('eval()');
  });

  it('should flag property lines with variable/expression values', async () => {
    const context = mockContext(['src/query.ts'], {
      // eslint-disable-next-line no-template-curly-in-string
      'src/query.ts': '    description: query(`SELECT * FROM ${table}`),',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('should skip comment lines', async () => {
    const context = mockContext(['src/safe.ts'], {
      'src/safe.ts': '// eval(code);\n* eval(code);\n/* eval(code); */',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should skip lines inside multi-line block comments', async () => {
    const context = mockContext(['src/safe.ts'], {
      'src/safe.ts': '/*\neval(code);\nconst fn = new Function("return 1");\n*/',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should report clean score for safe code', async () => {
    const context = mockContext(['src/safe.ts'], {
      'src/safe.ts': 'const result = JSON.parse(data);\nconsole.log(result);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('No code security issues');
  });

  it('should ignore non-source files', async () => {
    const context = mockContext(['src/data.json', 'src/image.png'], {
      'src/data.json': 'eval(code)',
      'src/image.png': 'eval(code)',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should work in PR mode', async () => {
    const context: AuditContext = {
      projectRoot: '/test',
      files: [],
      isPrMode: true,
      getChangedFiles: async () => ['src/unsafe.ts'],
      // eslint-disable-next-line no-template-curly-in-string
      getDiff: async () => '+exec(`open ${filePath}`);',
      readFile: async () => '',
      fileExists: async () => false,
    } as unknown as AuditContext;

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('should detect dangerouslySetInnerHTML usage', async () => {
    const context = mockContext(['src/component.tsx'], {
      'src/component.tsx': '<div dangerouslySetInnerHTML={ { __html: userInput } } />',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('dangerouslySetInnerHTML');
  });

  it('should detect setTimeout with string argument', async () => {
    const context = mockContext(['src/timer.ts'], {
      'src/timer.ts': 'setTimeout("alert(1)", 1000);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('setTimeout()');
  });

  it('should detect setInterval with string argument', async () => {
    const context = mockContext(['src/timer.ts'], {
      'src/timer.ts': 'setInterval("doSomething()", 500);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('setInterval()');
  });

  it('should not flag setTimeout with function argument', async () => {
    const context = mockContext(['src/timer.ts'], {
      'src/timer.ts': 'setTimeout(() => doSomething(), 1000);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag method calls like someObject.setTimeout with string argument', async () => {
    const context = mockContext(['src/custom.ts'], {
      'src/custom.ts': 'scheduler.setTimeout("task", 1000);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect window.setTimeout with string argument', async () => {
    const context = mockContext(['src/timer.ts'], {
      'src/timer.ts': 'window.setTimeout("alert(1)", 1000);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('setTimeout()');
  });

  it('should detect globalThis.setInterval with string argument', async () => {
    const context = mockContext(['src/timer.ts'], {
      'src/timer.ts': 'globalThis.setInterval("ping()", 5000);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('setInterval()');
  });

  it('should detect unsafe window.location assignment', async () => {
    const context = mockContext(['src/redirect.ts'], {
      'src/redirect.ts': 'window.location = userInput;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('window.location');
  });

  it('should detect unsafe window.location.href assignment', async () => {
    const context = mockContext(['src/redirect.ts'], {
      'src/redirect.ts': 'window.location.href = url;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('window.location');
  });

  it('should detect postMessage with wildcard origin', async () => {
    const context = mockContext(['src/messaging.ts'], {
      'src/messaging.ts': "window.postMessage(data, '*');",
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('postMessage');
  });

  it('should not flag postMessage with specific origin', async () => {
    const context = mockContext(['src/messaging.ts'], {
      'src/messaging.ts': "window.postMessage(data, 'https://example.com');",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect target="_blank" without rel="noopener"', async () => {
    const context = mockContext(['src/link.tsx'], {
      'src/link.tsx': '<a href="https://example.com" target="_blank">Link</a>',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('target="_blank"');
  });

  it('should not flag window.location comparisons', async () => {
    const context = mockContext(['src/check.ts'], {
      'src/check.ts': 'if (window.location === expected) {}',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag target="_blank" with rel="noopener" before target', async () => {
    const context = mockContext(['src/link.tsx'], {
      'src/link.tsx':
        '<a href="https://example.com" rel="noopener noreferrer" target="_blank">Link</a>',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag target="_blank" with rel="noopener" after target on the same line', async () => {
    const context = mockContext(['src/link.tsx'], {
      'src/link.tsx':
        '<a href="https://example.com" target="_blank" rel="noopener noreferrer">Link</a>',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag target="_blank" with rel="noopener" in multiline JSX attributes', async () => {
    const context = mockContext(['src/link.tsx'], {
      'src/link.tsx': `
        const LinkComponent = () => (
          <a
            href="https://example.com"
            target="_blank"
            rel="noopener"
          >
            Link
          </a>
        );
      `,
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });
});
