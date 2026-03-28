import { type AuditAspect, type AuditContext, type AspectResult, type AspectId } from '../../types';

interface PackageJsonScripts {
  [key: string]: string | undefined;
  prepare?: string;
}

interface PackageJson {
  husky?: unknown;
  gitHooks?: unknown;
  scripts?: PackageJsonScripts;
}

interface HookDetection {
  readonly name: string;
  readonly details: string;
}

async function detectHuskyHooks(context: AuditContext): Promise<HookDetection | undefined> {
  if (!(await context.fileExists('.husky'))) return undefined;

  let details = '\n**Husky Hooks:**\n';
  const huskyFiles = context.files.filter(
    (f) =>
      f.startsWith('.husky/') &&
      !f.includes('/_/') &&
      !f.endsWith('.gitkeep') &&
      !f.endsWith('.gitignore'),
  );

  if (huskyFiles.length === 0) {
    details += '_No active hooks found in .husky directory._\n';
  }

  for (const file of huskyFiles) {
    try {
      const content = await context.readFile(file);
      const hookName = file.replace('.husky/', '');
      details += `\n***${hookName}***:\n\`\`\`bash\n${content.trim()}\n\`\`\`\n`;
    } catch {
      details += `\n***${file}***: _Could not read content_\n`;
    }
  }

  return { name: 'Husky', details };
}

async function detectPreCommitHooks(context: AuditContext): Promise<HookDetection | undefined> {
  const preCommitFile = '.pre-commit-config.yaml';
  if (!(await context.fileExists(preCommitFile))) return undefined;

  try {
    const content = await context.readFile(preCommitFile);
    return {
      name: 'pre-commit',
      details: `\n**pre-commit configuration**:\n\`\`\`yaml\n${content.trim()}\n\`\`\`\n`,
    };
  } catch {
    return { name: 'pre-commit', details: '' };
  }
}

async function detectLefthookHooks(context: AuditContext): Promise<HookDetection | undefined> {
  for (const file of ['lefthook.yml', 'lefthook.yaml']) {
    if (await context.fileExists(file)) {
      try {
        const content = await context.readFile(file);
        return {
          name: 'Lefthook',
          details: `\n**Lefthook configuration** (${file}):\n\`\`\`yaml\n${content.trim()}\n\`\`\`\n`,
        };
      } catch {
        return { name: 'Lefthook', details: '' };
      }
    }
  }
  return undefined;
}

async function detectPackageJsonHooks(context: AuditContext): Promise<HookDetection | undefined> {
  try {
    const packageJsonContent = await context.readFile('package.json');
    const packageJson = JSON.parse(packageJsonContent) as PackageJson;

    let hasPackageConfig = false;
    let packageDetails = '\n**package.json configuration:**\n';

    if (packageJson.husky) {
      hasPackageConfig = true;
      packageDetails += `\n\`husky\` field:\n\`\`\`json\n${JSON.stringify(packageJson.husky, null, 2)}\n\`\`\`\n`;
    }
    if (packageJson.gitHooks) {
      hasPackageConfig = true;
      packageDetails += `\n\`gitHooks\` field:\n\`\`\`json\n${JSON.stringify(packageJson.gitHooks, null, 2)}\n\`\`\`\n`;
    }
    if (packageJson.scripts?.prepare?.includes('husky')) {
      hasPackageConfig = true;
      packageDetails += `\n\`prepare\` script: \`${packageJson.scripts.prepare}\`\n`;
    }

    if (hasPackageConfig) {
      return { name: 'package.json', details: packageDetails };
    }
  } catch {
    // Ignore error
  }
  return undefined;
}

export class GitHooksAspect implements AuditAspect {
  public readonly id = 'git-hooks' as AspectId;
  public readonly name = 'Git Hooks';

  public async run(context: AuditContext): Promise<AspectResult> {
    const detections: Array<HookDetection> = [];

    const husky = await detectHuskyHooks(context);
    if (husky) detections.push(husky);

    const preCommit = await detectPreCommitHooks(context);
    if (preCommit) detections.push(preCommit);

    const lefthook = await detectLefthookHooks(context);
    if (lefthook) detections.push(lefthook);

    const packageJsonHooks = await detectPackageJsonHooks(context);
    if (packageJsonHooks) detections.push(packageJsonHooks);

    if (detections.length > 0) {
      const foundNames = detections.map((d) => d.name);
      const hookDetails = detections.map((d) => d.details).join('');
      const hooksList = foundNames.map((h) => `- ${h}`).join('\n');
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: `Git hooks configured using: ${foundNames.join(', ')}.`,
        details: `Found evidence of git hooks:\n${hooksList}\n${hookDetails}`,
        issues: [],
      };
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 0,
      summary: 'No git hooks found.',
      details:
        'No .husky directory, .pre-commit-config.yaml, lefthook.yml, or relevant package.json configuration found.',
      issues: [
        {
          severity: 'medium',
          message: 'No git hooks configuration found',
          recommendation:
            'Configure git hooks (e.g., using Husky) to run checks before commit/push.',
        },
      ],
    };
  }
}
