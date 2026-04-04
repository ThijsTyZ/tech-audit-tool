import { type AuditContext } from '../../types';

export interface StructureCheckResult {
  readonly name: string;
  readonly isPassed: boolean;
  readonly detail: string;
}

export interface ProjectStructureResult {
  readonly score: number; // 0-1
  readonly checks: ReadonlyArray<StructureCheckResult>;
}

async function checkReadmeQuality(context: AuditContext): Promise<StructureCheckResult> {
  const hasReadme = await context.fileExists('README.md');
  if (!hasReadme) {
    return { name: 'README.md', isPassed: false, detail: 'not found' };
  }

  const content = await context.readFile('README.md');
  const hasMinLength = content.length >= 500;
  const hasHeadings = /^#{1,6}\s+\S/m.test(content);
  const hasSetupInstructions = /install|setup|getting started|quick start/i.test(content);

  const isPassed = hasMinLength && hasHeadings;
  const details: Array<string> = [`${content.length} chars`];
  if (hasHeadings) details.push('has headings');
  if (hasSetupInstructions) details.push('has setup instructions');
  if (!hasMinLength) details.push('too short');

  return {
    name: 'README.md',
    isPassed,
    detail: isPassed
      ? `good (${details.join(', ')})`
      : `needs improvement (${details.join(', ')})`,
  };
}

async function checkContributing(context: AuditContext): Promise<StructureCheckResult> {
  const hasContributing = await context.fileExists('CONTRIBUTING.md');
  if (!hasContributing) {
    return { name: 'CONTRIBUTING.md', isPassed: false, detail: 'not found' };
  }

  const content = await context.readFile('CONTRIBUTING.md');
  const isPassed = content.length >= 100;
  return {
    name: 'CONTRIBUTING.md',
    isPassed,
    detail: isPassed ? `found (${content.length} chars)` : 'found but too short',
  };
}

function checkFolderStructure(context: AuditContext): StructureCheckResult {
  const hasSourceFolder = context.files.some((file) => file.startsWith('src/'));
  const rootSourceFiles = context.files.filter(
    (file) =>
      !file.includes('/') &&
      (file.endsWith('.ts') ||
        file.endsWith('.js') ||
        file.endsWith('.tsx') ||
        file.endsWith('.jsx')),
  );
  const isTidy = hasSourceFolder || rootSourceFiles.length <= 3;

  if (!isTidy) {
    return {
      name: 'Folder structure',
      isPassed: false,
      detail: `${rootSourceFiles.length} source files in root — consider using src/`,
    };
  }

  return {
    name: 'Folder structure',
    isPassed: true,
    detail: hasSourceFolder ? 'src/ directory present' : 'clean root directory',
  };
}

async function checkPackageDescription(context: AuditContext): Promise<StructureCheckResult> {
  const hasPackageJson = await context.fileExists('package.json');
  if (!hasPackageJson) {
    return {
      name: 'package.json description',
      isPassed: false,
      detail: 'package.json not found',
    };
  }

  try {
    const content = await context.readFile('package.json');
    const parsed: unknown = JSON.parse(content);
    const description =
      typeof parsed === 'object' &&
      parsed !== null &&
      'description' in parsed &&
      typeof (parsed as Record<string, unknown>)['description'] === 'string'
        ? ((parsed as Record<string, unknown>)['description'] as string)
        : '';

    const isPassed = description.length >= 10;
    return {
      name: 'package.json description',
      isPassed,
      detail: isPassed ? 'has description' : 'missing or too short description',
    };
  } catch {
    return {
      name: 'package.json description',
      isPassed: false,
      detail: 'could not parse package.json',
    };
  }
}

function checkTypeInfo(context: AuditContext): StructureCheckResult {
  const hasTypeScript = context.files.some((file) => file.endsWith('.ts') || file.endsWith('.tsx'));
  const hasTsConfig = context.files.some(
    (file) => file === 'tsconfig.json' || file.endsWith('/tsconfig.json'),
  );

  const isPassed = hasTypeScript && hasTsConfig;

  if (isPassed) {
    return { name: 'Type information', isPassed: true, detail: 'TypeScript with tsconfig.json' };
  }
  if (hasTypeScript) {
    return {
      name: 'Type information',
      isPassed: false,
      detail: 'TypeScript files found but no tsconfig.json',
    };
  }
  return { name: 'Type information', isPassed: false, detail: 'no type information detected' };
}

export async function assessProjectStructure(
  context: AuditContext,
): Promise<ProjectStructureResult> {
  const checks = await Promise.all([
    checkReadmeQuality(context),
    checkContributing(context),
    Promise.resolve(checkFolderStructure(context)),
    checkPackageDescription(context),
    Promise.resolve(checkTypeInfo(context)),
  ]);

  const passedCount = checks.filter((check) => check.isPassed).length;
  const score = passedCount / checks.length;

  return { score, checks };
}
