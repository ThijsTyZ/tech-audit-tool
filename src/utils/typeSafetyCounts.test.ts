import { describe, expect, it } from 'vitest';

import {
  countNonNullAssertions,
  countTypeSafetyDeltaInDiff,
  countTypeSafetyInLine,
  createProjectDiffFileFilter,
  extractCode,
  parseDiffHeaderPath,
} from './typeSafetyCounts';

describe('extractCode', () => {
  it('drops comments and string literal text but keeps template interpolations', () => {
    expect(extractCode("const a = 'as any'; // user!.name")).toBe("const a = ''; ");
    expect(extractCode('const b = /* x as Y */ c;')).toBe('const b =   c;');
    expect(extractCode(`const t = \`Hi \${user!.name}, \${\`n\${m as any}\`}!\`;`)).toBe(
      `const t = \`\${user!.name}\${\`\${m as any}\`}\`;`,
    );
    expect(extractCode(String.raw`const e = 'it\'s as any';`)).toBe("const e = '';");
  });

  it('skips regular-expression literals, including quotes and slashes in classes', () => {
    expect(extractCode('const result = value.replace(/"/g, replacement as any);')).toBe(
      'const result = value.replace(/_/, replacement as any);',
    );
    expect(extractCode(String.raw`const re = /["'/]\/as any/u; // c`)).toBe('const re = /_/; ');
    expect(extractCode('const half = total / 2; // as any')).toBe('const half = total / 2; ');
    expect(extractCode('const ratio = left! / (right as any) / divisor;')).toBe(
      'const ratio = left! / (right as any) / divisor;',
    );
    expect(extractCode('const next = left++ / (right as any) / 2;')).toBe(
      'const next = left++ / (right as any) / 2;',
    );
    expect(extractCode('const isMatch = !/as any/.test(text);')).toBe(
      'const isMatch = !/_/.test(text);',
    );
    expect(extractCode(String.raw`return /\d+/.test(text);`)).toBe('return /_/.test(text);');
  });
});

describe('countNonNullAssertions', () => {
  it('counts member access, index, call and trailing assertions', () => {
    expect(countNonNullAssertions('const name = user!.profile![0]!.name;')).toBe(3);
    expect(countNonNullAssertions('callback!();')).toBe(1);
    expect(countNonNullAssertions('return value!')).toBe(1);
  });

  it('counts assertions followed by operators, braces or whitespace', () => {
    expect(countNonNullAssertions('const sum = value! + 1;')).toBe(1);
    expect(countNonNullAssertions('const box = { value: value! };')).toBe(1);
    expect(countNonNullAssertions('return value! ;')).toBe(1);
    expect(countNonNullAssertions(`const label = \`\${user!.name}\`;`)).toBe(1);
  });

  it('ignores definite assignments, inline comments and JSX text', () => {
    expect(countNonNullAssertions('let value!: string;')).toBe(0);
    expect(countNonNullAssertions('const ready = true; // user!.name')).toBe(0);
    expect(countNonNullAssertions('const ready = /* user!.name */ true;')).toBe(0);
    expect(countNonNullAssertions('<p>Hello! world</p>')).toBe(0);
  });

  it('ignores negation, inequality, strings and comments', () => {
    expect(countNonNullAssertions('if (!ready && a !== b && c != d) {}')).toBe(0);
    expect(countNonNullAssertions("toast('Saved!');")).toBe(0);
    expect(countNonNullAssertions('// value!.name')).toBe(0);
  });
});

describe('countTypeSafetyInLine', () => {
  it('counts any annotations, any casts, assertions and non-null assertions', () => {
    expect(countTypeSafetyInLine('function f(input: any) { return input as any; }')).toEqual({
      anyUsages: 2,
      typeAssertions: 0,
      nonNullAssertions: 0,
    });
    expect(countTypeSafetyInLine('const user = data as unknown as User;')).toEqual({
      anyUsages: 0,
      typeAssertions: 1,
      nonNullAssertions: 0,
    });
    expect(countTypeSafetyInLine('const el = ref.current! as HTMLElement;')).toEqual({
      anyUsages: 0,
      typeAssertions: 1,
      nonNullAssertions: 1,
    });
  });

  it('skips const assertions, imports and JSON.parse casts', () => {
    const empty = { anyUsages: 0, typeAssertions: 0, nonNullAssertions: 0 };
    expect(countTypeSafetyInLine("const modes = ['a', 'b'] as const;")).toEqual(empty);
    expect(countTypeSafetyInLine("import { x as y } from './x';")).toEqual(empty);
    expect(countTypeSafetyInLine('const config = JSON.parse(text) as Config;')).toEqual(empty);
  });

  it('ignores casts inside string literals and comments', () => {
    const empty = { anyUsages: 0, typeAssertions: 0, nonNullAssertions: 0 };
    expect(countTypeSafetyInLine('const text = "as any";')).toEqual(empty);
    expect(countTypeSafetyInLine("const text = 'as unknown as User';")).toEqual(empty);
    expect(countTypeSafetyInLine('const text = `as Widget`; // value as any')).toEqual(empty);
    expect(countTypeSafetyInLine(`const text = \`\${value as Widget}\`;`)).toEqual({
      ...empty,
      typeAssertions: 1,
    });
  });
});

describe('countTypeSafetyDeltaInDiff', () => {
  it('nets added against removed lines in TypeScript sources only', () => {
    const diff = [
      'diff --git a/src/user.ts b/src/user.ts',
      '--- a/src/user.ts',
      '+++ b/src/user.ts',
      '@@ -1,3 +1,3 @@',
      '-const user = data as any;',
      '+const user = data as User;',
      '+const name = user!.name;',
      ' export { user };',
      'diff --git a/README.md b/README.md',
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1 +1 @@',
      '+Use `value!.name` with care: any',
    ].join('\n');

    expect(countTypeSafetyDeltaInDiff(diff)).toEqual({
      anyUsages: -1,
      typeAssertions: 1,
      nonNullAssertions: 1,
    });
  });
});

describe('parseDiffHeaderPath', () => {
  it('reads plain and git-quoted post-image paths', () => {
    expect(parseDiffHeaderPath('diff --git a/src/a.ts b/src/a.ts')).toBe('src/a.ts');
    expect(
      parseDiffHeaderPath(String.raw`diff --git "a/src/caf\303\251.ts" "b/src/caf\303\251.ts"`),
    ).toBe('src/café.ts');
    expect(parseDiffHeaderPath(String.raw`diff --git "a/src/\"q\".ts" "b/src/\"q\".ts"`)).toBe(
      'src/"q".ts',
    );
    expect(parseDiffHeaderPath('diff --git garbage')).toBeUndefined();
  });
});

describe('countTypeSafetyDeltaInDiff file sections', () => {
  it('counts quoted paths and never carries counting over to an unreadable header', () => {
    const diff = [
      String.raw`diff --git "a/src/caf\303\251.ts" "b/src/caf\303\251.ts"`,
      '@@ -1 +1 @@',
      '+const a = b as any;',
      'diff --git garbage',
      '@@ -1 +1 @@',
      '+const c = d as any;',
    ].join('\n');

    expect(countTypeSafetyDeltaInDiff(diff)).toEqual({
      anyUsages: 1,
      typeAssertions: 0,
      nonNullAssertions: 0,
    });
  });

  it('skips tests and vendor files by default', () => {
    const diff = [
      'diff --git a/src/a.test.ts b/src/a.test.ts',
      '@@ -1 +1 @@',
      '+const a = b as any;',
    ].join('\n');

    expect(countTypeSafetyDeltaInDiff(diff).anyUsages).toBe(0);
  });
});

describe('createProjectDiffFileFilter', () => {
  const filter = createProjectDiffFileFilter({
    projectRoot: '/repo',
    files: ['src/a.ts'],
    workspacePaths: ['packages/api'],
    config: { ignore: ['generated/**'] },
  });

  it('counts existing files only when the project audits them', () => {
    expect(filter({ path: 'src/a.ts', isDeleted: false })).toBe(true);
    expect(filter({ path: 'src/excluded.ts', isDeleted: false })).toBe(false);
  });

  it('counts deleted files inside the project, outside sub-projects and ignores', () => {
    expect(filter({ path: 'src/old.ts', isDeleted: true })).toBe(true);
    expect(filter({ path: 'packages/api/src/old.ts', isDeleted: true })).toBe(false);
    expect(filter({ path: 'generated/old.ts', isDeleted: true })).toBe(false);
  });

  it('excludes files outside a workspace project', () => {
    const workspaceFilter = createProjectDiffFileFilter({
      projectRoot: '/repo/packages/web',
      monorepoRoot: '/repo',
      files: ['src/a.ts'],
      config: {},
    });
    expect(workspaceFilter({ path: 'packages/web/src/a.ts', isDeleted: false })).toBe(true);
    expect(workspaceFilter({ path: 'packages/api/src/a.ts', isDeleted: true })).toBe(false);
  });

  it('judges source directories by the project path, not the repository path', () => {
    const documentationFilter = createProjectDiffFileFilter({
      projectRoot: '/repo/packages/docs',
      monorepoRoot: '/repo',
      files: ['src/a.ts', 'vendor/b.ts'],
      config: {},
    });
    expect(documentationFilter({ path: 'packages/docs/src/a.ts', isDeleted: false })).toBe(true);
    expect(documentationFilter({ path: 'packages/docs/vendor/b.ts', isDeleted: false })).toBe(
      false,
    );
    expect(documentationFilter({ path: 'packages/docs/src/a.test.ts', isDeleted: true })).toBe(
      false,
    );
  });

  it('is applied by countTypeSafetyDeltaInDiff, recognising deleted files', () => {
    const diff = [
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-const a = b as any;',
      'diff --git a/packages/api/src/c.ts b/packages/api/src/c.ts',
      '@@ -1 +1 @@',
      '+const c = d as any;',
    ].join('\n');

    expect(countTypeSafetyDeltaInDiff(diff, filter)).toEqual({
      anyUsages: -1,
      typeAssertions: 0,
      nonNullAssertions: 0,
    });
  });
});
