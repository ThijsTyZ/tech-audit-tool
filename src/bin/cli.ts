#!/usr/bin/env node
import { Command } from 'commander';
import path from 'path';
import chalk from 'chalk';
import fg from 'fast-glob';
import dotenv from 'dotenv';
import { AuditRunner } from '../core/AuditRunner';
import { FileSystemAuditContext } from '../core/AuditContext';
import { TypeScriptAspect } from '../aspects/TypeScriptAspect';
import { EslintAspect } from '../aspects/EslintAspect';
import { PrettierAspect } from '../aspects/PrettierAspect';
import { DependenciesAspect } from '../aspects/DependenciesAspect';
import { DocumentationAspect } from '../aspects/DocumentationAspect';
import { GitHooksAspect } from '../aspects/GitHooksAspect';
import { ComplexityAspect } from '../aspects/ComplexityAspect';
import { TestCoverageAspect } from '../aspects/TestCoverageAspect';
import { PipelineAspect } from '../aspects/PipelineAspect';
import { AiReadinessAspect } from '../aspects/AiReadinessAspect';
import { SecretsAspect } from '../aspects/SecretsAspect';
import { HardcodedUrlAspect } from '../aspects/HardcodedUrlAspect';
import { ArchitectureAspect } from '../aspects/ArchitectureAspect';
import { CommentedCodeAspect } from '../aspects/CommentedCodeAspect';
import { TodoCommentsAspect } from '../aspects/TodoCommentsAspect';
import { TypeScriptOverridesAspect } from '../aspects/TypeScriptOverridesAspect';
import { EslintOverridesAspect } from '../aspects/EslintOverridesAspect';
import { TypeScriptCastingAspect } from '../aspects/TypeScriptCastingAspect';
import { TypeScriptTypesAspect } from '../aspects/TypeScriptTypesAspect';
import { VariableDeclarationAspect } from '../aspects/VariableDeclarationAspect';
import { AnthropicService } from '../services/AnthropicService';
import { OpenAiService } from '../services/OpenAiService';

// Load environment variables
dotenv.config();

const program = new Command();

program
  .name('tech-audit')
  .description('AI-powered tech audit tool for frontend projects')
  .version('1.0.0')
  .argument('[directory]', 'Directory to audit', '.')
  .option('--anthropic-key <key>', 'Anthropic API Key')
  .option('--openai-key <key>', 'OpenAI API Key')
  .option('--provider <provider>', 'AI Provider (anthropic or openai)')
  .option('--output <file>', 'Output report filename')
  .action(
    async (
      directory: string,
      options: { anthropicKey?: string; openaiKey?: string; provider?: string; output?: string },
    ): Promise<void> => {
      const rootDirectory = path.resolve(process.cwd(), directory);
      console.log(chalk.blue(`Initializing audit at: ${rootDirectory}`));

      const anthropicKey = options.anthropicKey || process.env['ANTHROPIC_API_KEY'];
      const openaiKey = options.openaiKey || process.env['OPENAI_API_KEY'];
      const provider = options.provider || process.env['AI_PROVIDER'] || 'anthropic';

      let aiService;

      if (provider === 'openai' && openaiKey) {
        aiService = new OpenAiService(openaiKey);
      } else if (provider === 'anthropic' && anthropicKey) {
        aiService = new AnthropicService(anthropicKey);
      } else if (anthropicKey) {
        aiService = new AnthropicService(anthropicKey);
      } else if (openaiKey) {
        aiService = new OpenAiService(openaiKey);
      } else {
        console.warn(
          chalk.yellow(
            'Warning: No AI API Key provided (Anthropic or OpenAI). AI-powered aspects will be skipped.',
          ),
        );
        console.warn(chalk.yellow('Set ANTHROPIC_API_KEY or OPENAI_API_KEY in .env'));
      }

      // Define available aspects
      const availableAspects = [
        {
          id: 'typescript',
          name: 'TypeScript Configuration',
          value: 'typescript',
          create: (): TypeScriptAspect => new TypeScriptAspect(),
        },
        {
          id: 'typescript-overrides',
          name: 'TypeScript Overrides',
          value: 'typescript-overrides',
          create: (): TypeScriptOverridesAspect => new TypeScriptOverridesAspect(),
        },
        {
          id: 'typescript-casting',
          name: 'TypeScript Casting',
          value: 'typescript-casting',
          create: (): TypeScriptCastingAspect => new TypeScriptCastingAspect(),
        },
        {
          id: 'typescript-types',
          name: 'TypeScript Types',
          value: 'typescript-types',
          create: (): TypeScriptTypesAspect => new TypeScriptTypesAspect(),
        },
        {
          id: 'variable-declaration',
          name: 'Variable Declaration',
          value: 'variable-declaration',
          create: (): VariableDeclarationAspect => new VariableDeclarationAspect(),
        },
        {
          id: 'eslint',
          name: 'ESLint Configuration',
          value: 'eslint',
          create: (): EslintAspect => new EslintAspect(),
        },
        {
          id: 'eslint-overrides',
          name: 'ESLint Overrides',
          value: 'eslint-overrides',
          create: (): EslintOverridesAspect => new EslintOverridesAspect(),
        },
        {
          id: 'prettier',
          name: 'Prettier Configuration',
          value: 'prettier',
          create: (): PrettierAspect => new PrettierAspect(),
        },
        {
          id: 'dependencies',
          name: 'Dependencies',
          value: 'dependencies',
          create: (): DependenciesAspect => new DependenciesAspect(),
        },
        {
          id: 'git-hooks',
          name: 'Git Hooks',
          value: 'git-hooks',
          create: (): GitHooksAspect => new GitHooksAspect(),
        },
        {
          id: 'complexity',
          name: 'Code Complexity',
          value: 'complexity',
          create: (): ComplexityAspect => new ComplexityAspect(),
        },
        {
          id: 'commented-code',
          name: 'Commented Code',
          value: 'commented-code',
          create: (): CommentedCodeAspect => new CommentedCodeAspect(),
        },
        {
          id: 'todo-comments',
          name: 'TODO Comments',
          value: 'todo-comments',
          create: (): TodoCommentsAspect => new TodoCommentsAspect(),
        },
        {
          id: 'test-coverage',
          name: 'Test Coverage',
          value: 'test-coverage',
          create: (): TestCoverageAspect => new TestCoverageAspect(),
        },
        {
          id: 'pipeline',
          name: 'CI/CD Pipeline',
          value: 'pipeline',
          create: (): PipelineAspect => new PipelineAspect(),
        },
        {
          id: 'ai-readiness',
          name: 'AI Readiness',
          value: 'ai-readiness',
          create: (): AiReadinessAspect => new AiReadinessAspect(),
        },
        {
          id: 'secrets',
          name: 'Secrets & Security',
          value: 'secrets',
          create: (): SecretsAspect => new SecretsAspect(),
        },
        {
          id: 'hardcoded-urls',
          name: 'Hardcoded URLs',
          value: 'hardcoded-urls',
          create: (): HardcodedUrlAspect => new HardcodedUrlAspect(),
        },
        {
          id: 'architecture-analysis',
          name: 'Architecture Analysis (AI)',
          value: 'architecture-analysis',
          create: (): ArchitectureAspect => new ArchitectureAspect(),
        },
      ];

      if (aiService) {
        availableAspects.push({
          id: 'documentation',
          name: 'Documentation (AI)',
          value: 'documentation',
          create: (): DocumentationAspect => new DocumentationAspect(),
        });
      }

      // --- 1. Aspect Selection (Once for all projects) ---
      let selectedAspectIds: Array<string> = [];

      const enabledAspectsEnvironment = process.env['ENABLED_ASPECTS'];
      if (enabledAspectsEnvironment) {
        const environmentAspects = enabledAspectsEnvironment
          .split(',')
          .map((s) => s.trim().toLowerCase());
        selectedAspectIds = environmentAspects.filter((id) =>
          availableAspects.some((a) => a.id === id),
        );
        if (selectedAspectIds.length === 0) {
          console.warn(
            chalk.yellow(
              'Warning: No valid aspects found in ENABLED_ASPECTS. Falling back to interactive selection.',
            ),
          );
        }
      }

      if (selectedAspectIds.length === 0) {
        const inquirerModule = await import('inquirer');
        const inquirer = inquirerModule.default;
        const answers = (await inquirer.prompt([
          {
            type: 'checkbox',
            name: 'aspects',
            message: 'Select aspects to audit:',
            choices: availableAspects.map((a) => ({ name: a.name, value: a.value, checked: true })),
            validate: (answer: Array<string>): string | boolean => {
              if (answer.length < 1) return 'You must choose at least one aspect.';
              return true;
            },
          },
        ])) as { aspects: Array<string> };
        selectedAspectIds = answers.aspects;
      }

      // --- 2. Project Discovery (Monorepo Support) ---
      const fs = await import('fs/promises');

      interface ProjectInfo {
        name: string;
        path: string;
        isRoot: boolean;
        parentName?: string;
      }

      const projectsToAudit: Array<ProjectInfo> = [];

      // Read root package.json
      interface PackageJson {
        name?: string;
        workspaces?: Array<string> | { packages?: Array<string> };
      }
      let rootPackageJson: PackageJson = {};
      try {
        const rootPackageContent = await fs.readFile(
          path.join(rootDirectory, 'package.json'),
          'utf-8',
        );
        rootPackageJson = JSON.parse(rootPackageContent) as PackageJson;
      } catch (_error) {
        console.warn(chalk.yellow('Warning: Could not read root package.json'));
      }

      const rootProjectName = rootPackageJson.name || 'unknown-project';
      projectsToAudit.push({
        name: rootProjectName,
        path: rootDirectory,
        isRoot: true,
      });

      // Check for workspaces
      if (rootPackageJson.workspaces) {
        console.log(chalk.blue('Monorepo detected. Scanning for workspaces...'));
        const workspacePatterns = Array.isArray(rootPackageJson.workspaces)
          ? rootPackageJson.workspaces
          : rootPackageJson.workspaces.packages || [];

        // Ensure patterns match package.json files
        const patterns = workspacePatterns.map((p: string) =>
          p.endsWith('/') ? `${p}package.json` : `${p}/package.json`,
        );

        const subProjectFiles = await fg(patterns, { cwd: rootDirectory, absolute: true });

        for (const file of subProjectFiles) {
          const subDirectory = path.dirname(file);
          try {
            const packageContent = await fs.readFile(file, 'utf-8');
            const parsedPackage = JSON.parse(packageContent) as PackageJson;
            projectsToAudit.push({
              name: parsedPackage.name || path.basename(subDirectory),
              path: subDirectory,
              isRoot: false,
              parentName: rootProjectName,
            });
          } catch (_error) {
            // Ignore invalid package.json
          }
        }
        console.log(chalk.blue(`Found ${(projectsToAudit.length - 1).toString()} sub-projects.`));
      }

      // --- 3. Execution Loop ---
      const { reportGenerator } = await import('../core/ReportGenerator');

      for (const project of projectsToAudit) {
        console.log(
          chalk.magenta.bold(
            `\n\n>>> Auditing Project: ${project.name} (${project.isRoot ? 'Root' : 'Sub-project'})`,
          ),
        );

        // Scan for files in this project
        const files = await fg(['**/*'], {
          cwd: project.path,
          ignore: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/.git/**'],
          dot: true,
        });

        const context = new FileSystemAuditContext(project.path, files, aiService);
        const runner = new AuditRunner();

        // Register selected aspects
        selectedAspectIds.forEach((id) => {
          const aspect = availableAspects.find((a) => a.id === id);
          if (aspect) {
            runner.registerAspect(aspect.create());
          }
        });

        const result = await runner.run(context);
        result.projectName = project.name;

        console.log(chalk.green(`\nAudit Complete for ${project.name}!`));
        console.log(chalk.bold(`Overall Score: ${result.overallScore.toString()}/100`));

        // Generate Report
        const reportContent = reportGenerator.generateMarkdown(result);

        let outputFilename = options.output;

        // If output filename is provided and we have multiple projects, we can't use the same filename for all.
        // In that case, we append the project name.
        if (outputFilename && projectsToAudit.length > 1) {
          const extension = path.extname(outputFilename);
          const base = path.basename(outputFilename, extension);
          outputFilename = `${base}-${project.name.replace(/[^a-z0-9]/gi, '-').toLowerCase()}${extension}`;
        } else if (!outputFilename) {
          // Default naming convention with timestamp
          const now = new Date();
          const timestamp = now
            .toISOString()
            .replace(/T/, '-') // replace T with a dash
            .replace(/\..+/, '') // delete the dot and everything after
            .replace(/:/g, ''); // remove colons

          const safeProjectName = project.name.replace(/[^a-z0-9]/gi, '-').toLowerCase();
          if (project.isRoot) {
            outputFilename = `${safeProjectName}-audit-${timestamp}.md`;
          } else {
            const safeParentName = (project.parentName || 'root')
              .replace(/[^a-z0-9]/gi, '-')
              .toLowerCase();
            outputFilename = `${safeParentName}-${safeProjectName}-audit-${timestamp}.md`;
          }
        }

        const reportsDirectory = path.resolve(process.cwd(), 'audit-reports');
        try {
          await fs.mkdir(reportsDirectory, { recursive: true });
        } catch (_error) {
          // Ignore
        }

        const outputPath = path.join(reportsDirectory, outputFilename);

        let write = true;
        try {
          await fs.access(outputPath);
          // File exists, ask for confirmation
          // We ask for confirmation for EACH file to be safe, or we could add a --force flag later
          const inquirerModule = await import('inquirer');
          const inquirer = inquirerModule.default;
          const { overwrite } = (await inquirer.prompt([
            {
              type: 'confirm',
              name: 'overwrite',
              message: `File ${outputFilename} already exists. Overwrite?`,
              default: false,
            },
          ])) as { overwrite: boolean };
          write = overwrite;
        } catch (_error) {
          // File does not exist, proceed
        }

        if (write) {
          await fs.writeFile(outputPath, reportContent);
          console.log(chalk.green(`Report saved to: ${outputPath}`));
        } else {
          console.log(chalk.yellow(`Report generation cancelled for ${project.name}.`));
        }
      }
    },
  );

program.parse();
