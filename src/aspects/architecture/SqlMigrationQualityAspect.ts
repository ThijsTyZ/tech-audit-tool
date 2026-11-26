import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

const migrationPathSegments = new Set(['migrations', 'migration', 'migrate']);

// "ALTER TABLE x DROP COLUMN y" / "... DROP CONSTRAINT y" already contain the "DROP ..."
// substring matched below.
const destructiveSqlPattern =
  /\b(?:DROP\s+(?:TABLE|COLUMN|DATABASE|INDEX|CONSTRAINT)|TRUNCATE\s+TABLE)\b/i;
const destructiveScriptPattern =
  /\.(?:dropTable|dropTableIfExists|dropColumn|dropColumns|dropIndex|dropForeign|dropUnique|dropPrimary)\s*\(/i;
const rollbackMarkerPattern = /--\s*(?:down|rollback|undo)\b/i;

const selectStarPatterns: ReadonlyArray<RegExp> = [
  /SELECT\s+\*\s+FROM\b/i,
  /\.select\(\s*(?:\[\s*)?['"]\*['"]\s*(?:\]\s*)?\)/i,
];

const sqlWritePattern = /\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/gi;
const sqlTransactionPattern = /\b(?:BEGIN|START\s+TRANSACTION)\b/i;
const scriptWritePattern = /\.(?:insert|update|del|delete)\s*\(/g;
const scriptTransactionPattern = /\.transaction\s*\(/i;

const sqlForeignKeyPattern = /FOREIGN\s+KEY\s*\(\s*["`]?(\w+)["`]?\s*\)\s*REFERENCES/gi;
// A column definition with an inline REFERENCES; table constraints (`FOREIGN KEY (...)`,
// `CONSTRAINT name ...`) are not columns and are matched by sqlForeignKeyPattern instead.
const sqlInlineReferencesPattern =
  // eslint-disable-next-line sonarjs/super-linear-regex -- line-anchored (m flag) and never crosses a newline
  /^\s*(?!(?:FOREIGN|CONSTRAINT)\b)["`]?(\w+)["`]?\s+\w+(?:\([^)]*\))?[^,\n]*\bREFERENCES\s+/gim;
const sqlIndexPattern = /CREATE\s+(?:UNIQUE\s+)?INDEX\s+\S+\s+ON\s+\S+\s*\(\s*["`]?(\w+)["`]?/gi;
const sqlInlineIndexPattern = /\b(?:INDEX|UNIQUE)\s*\(\s*["`]?(\w+)["`]?\s*\)/gi;
// Excludes "FOREIGN KEY (col)" so a foreign-key declaration isn't mistaken for its own index.
const sqlStandaloneKeyPattern = /(?<!FOREIGN\s)\bKEY\s*\(\s*["`]?(\w+)["`]?\s*\)/gi;

const scriptForeignKeyChainPattern =
  /\.\w+\(\s*['"](\w+)['"]\s*\)(?:\s*\.\w+\([^()]*\))*\s*\.references\(/g;
const scriptForeignExplicitPattern = /\.foreign\(\s*['"](\w+)['"]/g;
const scriptIndexPattern = /\.(?:index|unique)\(\s*['"](\w+)['"]/g;

function isMigrationFile(relativePath: string): boolean {
  return relativePath
    .toLowerCase()
    .split('/')
    .some((segment) => migrationPathSegments.has(segment));
}

function toDownSiblingPath(relativePath: string): string | undefined {
  const downPath = relativePath.replace(/(^|[._/-])up([._-])/i, '$1down$2');
  return downPath === relativePath ? undefined : downPath;
}

function isDownMigrationFile(relativePath: string): boolean {
  return /(^|[._/-])down(?:[._-]|$)/i.test(relativePath);
}

function extractBalancedBlock(content: string, openBraceIndex: number): string {
  let depth = 0;
  for (let index = openBraceIndex; index < content.length; index += 1) {
    const character = content.charAt(index);
    if (character === '{') {
      depth += 1;
    } else if (character === '}') {
      depth -= 1;
      if (depth === 0) {
        return content.slice(openBraceIndex + 1, index);
      }
    }
  }
  return content.slice(openBraceIndex + 1);
}

function extractFunctionBody(content: string, functionName: string): string | undefined {
  const patterns = [
    new RegExp(String.raw`\b${functionName}\s*\([^)]*\)\s*(?::\s*[^{]+)?\{`),
    new RegExp(String.raw`exports\.${functionName}\s*=\s*(?:async\s+)?function\s*\([^)]*\)\s*\{`),
    new RegExp(String.raw`exports\.${functionName}\s*=\s*(?:async\s*)?\([^)]*\)\s*=>\s*\{`),
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(content);
    if (match) {
      const openBraceIndex = match.index + match[0].length - 1;
      return extractBalancedBlock(content, openBraceIndex);
    }
  }
  return undefined;
}

function isTrivialBody(body: string): boolean {
  const stripped = body
    .replaceAll(/\/\*[\s\S]*?\*\//g, '')
    // eslint-disable-next-line sonarjs/super-linear-regex -- each match ends at its line end
    .replaceAll(/\/\/.*$/gm, '')
    .trim();
  return stripped === '' || /^return\s*(?:Promise\.resolve\(\)\s*)?;?$/.test(stripped);
}

function collectMatches(pattern: RegExp, content: string, into: Set<string>): void {
  for (const match of content.matchAll(pattern)) {
    const captured = match[1];
    if (captured !== undefined) {
      into.add(captured.toLowerCase());
    }
  }
}

function buildDestructiveIssue(relativePath: string): AuditIssue {
  return {
    severity: 'high',
    confidence: 'medium',
    message: `Destructive migration without an apparent rollback/down path: ${relativePath}`,
    filePath: relativePath,
    recommendation:
      'Add a down/rollback migration (or documented undo steps) before shipping a destructive schema change.',
  };
}

function checkDestructiveMigrationRaw(
  content: string,
  relativePath: string,
  migrationFilePathsLower: ReadonlySet<string>,
): AuditIssue | undefined {
  if (!destructiveSqlPattern.test(content)) return undefined;

  const downSibling = toDownSiblingPath(relativePath);
  if (downSibling !== undefined && migrationFilePathsLower.has(downSibling.toLowerCase())) {
    return undefined;
  }
  if (rollbackMarkerPattern.test(content)) return undefined;

  return buildDestructiveIssue(relativePath);
}

function checkDestructiveMigrationScript(
  content: string,
  relativePath: string,
): AuditIssue | undefined {
  const upBody = extractFunctionBody(content, 'up');
  if (upBody === undefined) return undefined;
  if (!destructiveSqlPattern.test(upBody) && !destructiveScriptPattern.test(upBody))
    return undefined;

  const downBody = extractFunctionBody(content, 'down');
  if (downBody !== undefined && !isTrivialBody(downBody)) return undefined;

  return buildDestructiveIssue(relativePath);
}

function buildTransactionIssue(relativePath: string): AuditIssue {
  return {
    severity: 'medium',
    confidence: 'low',
    message: `Multiple write statements in ${relativePath} without an apparent transaction wrapper`,
    filePath: relativePath,
    recommendation:
      'Wrap multi-statement writes in a transaction so a partial failure cannot leave the database in an inconsistent state.',
  };
}

function checkMissingTransactionRaw(content: string, relativePath: string): AuditIssue | undefined {
  const writeCount = content.match(sqlWritePattern)?.length ?? 0;
  if (writeCount < 2 || sqlTransactionPattern.test(content)) return undefined;
  return buildTransactionIssue(relativePath);
}

function checkMissingTransactionScript(
  content: string,
  relativePath: string,
): AuditIssue | undefined {
  const writeCount = content.match(scriptWritePattern)?.length ?? 0;
  if (writeCount < 2 || scriptTransactionPattern.test(content)) return undefined;
  return buildTransactionIssue(relativePath);
}

function findForeignKeyColumnsWithoutIndex(
  content: string,
  isSqlFile: boolean,
): ReadonlyArray<string> {
  const foreignKeyColumns = new Set<string>();
  const indexedColumns = new Set<string>();

  if (isSqlFile) {
    collectMatches(sqlForeignKeyPattern, content, foreignKeyColumns);
    collectMatches(sqlInlineReferencesPattern, content, foreignKeyColumns);
    collectMatches(sqlIndexPattern, content, indexedColumns);
    collectMatches(sqlInlineIndexPattern, content, indexedColumns);
    collectMatches(sqlStandaloneKeyPattern, content, indexedColumns);
  } else {
    collectMatches(scriptForeignKeyChainPattern, content, foreignKeyColumns);
    collectMatches(scriptForeignExplicitPattern, content, foreignKeyColumns);
    collectMatches(scriptIndexPattern, content, indexedColumns);
  }

  return [...foreignKeyColumns].filter((column) => !indexedColumns.has(column));
}

function findSelectStarIssues(content: string, relativePath: string): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];

  for (const pattern of selectStarPatterns) {
    const globalPattern = new RegExp(pattern.source, `${pattern.flags}g`);
    for (const match of content.matchAll(globalPattern)) {
      const line = content.slice(0, match.index).split('\n').length;

      issues.push({
        severity: 'low',
        confidence: 'high',
        message: 'Query selects all columns with SELECT * instead of naming needed columns',
        filePath: relativePath,
        line,
        snippet: match[0].replaceAll(/\s+/g, ' ').trim().slice(0, 120),
        recommendation:
          'Select only the columns you need to reduce payload size and avoid breaking on schema changes.',
      });
    }
  }
  return issues;
}

export class SqlMigrationQualityAspect implements AuditAspect {
  public readonly id = 'sql-migration-quality' as AspectId;
  public readonly name = 'SQL / Migration Quality';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, [
      '.sql',
      '.js',
      '.ts',
      '.jsx',
      '.tsx',
    ]);

    const migrationFilePathsLower = new Set(
      sourceFiles
        .map((file) => toRelativePosixPath(file, context.projectRoot))
        .filter((relativePath) => isMigrationFile(relativePath))
        .map((relativePath) => relativePath.toLowerCase()),
    );

    let scannedMigrationFileCount = 0;

    for (const file of sourceFiles) {
      const relativePath = toRelativePosixPath(file, context.projectRoot);
      let content: string;
      try {
        content = await context.readFile(file);
      } catch {
        continue;
      }

      for (const issue of findSelectStarIssues(content, relativePath)) {
        issues.push(issue);
        score -= 3;
      }

      if (!isMigrationFile(relativePath)) continue;
      scannedMigrationFileCount += 1;

      const isSqlFile = relativePath.toLowerCase().endsWith('.sql');

      let destructiveIssue: AuditIssue | undefined;
      if (!isDownMigrationFile(relativePath)) {
        destructiveIssue = isSqlFile
          ? checkDestructiveMigrationRaw(content, relativePath, migrationFilePathsLower)
          : checkDestructiveMigrationScript(content, relativePath);
      }
      if (destructiveIssue) {
        issues.push(destructiveIssue);
        score -= 15;
      }

      for (const column of findForeignKeyColumnsWithoutIndex(content, isSqlFile)) {
        issues.push({
          severity: 'medium',
          confidence: 'medium',
          message: `Foreign key column "${column}" has no apparent index in ${relativePath}`,
          filePath: relativePath,
          recommendation: `Add an index on "${column}" to avoid slow joins and lookups on the foreign key.`,
        });
        score -= 6;
      }

      const transactionIssue = isSqlFile
        ? checkMissingTransactionRaw(content, relativePath)
        : checkMissingTransactionScript(content, relativePath);
      if (transactionIssue) {
        issues.push(transactionIssue);
        score -= 8;
      }
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} SQL/migration quality issue(s).`
          : 'No SQL/migration quality issues found.',
      details: `Scanned ${sourceFiles.length.toString()} files (${scannedMigrationFileCount.toString()} migration files) for destructive migrations, missing foreign-key indexes, SELECT * usage, and unwrapped multi-statement writes.`,
      issues,
    };
  }
}
