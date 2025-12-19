#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import fg from 'fast-glob';
import path from 'path';

import { getAvailableAspects } from '../config/aspects';
import { FileSystemAuditContext } from '../core/AuditContext';
import { AuditRunner } from '../core/AuditRunner';
import { AnthropicService } from '../services/AnthropicService';
import { OpenAiService } from '../services/OpenAiService';
import { addProjectToHistory, getProjectChoices } from '../utils/projectHistory';

// Load environment variables
dotenv.config();

const program = new Command();

program
  .name('tech-audit')
  .description('AI-powered tech audit tool for frontend projects')
  .version('1.0.0')
  .argument('[directory]', 'Directory to audit')
  .option('--anthropic-key <key>', 'Anthropic API Key')
  .option('--openai-key <key>', 'OpenAI API Key')
  .option('--provider <provider>', 'AI Provider (anthropic or openai)')
  .option('--output <file>', 'Output report filename')
  .action(
    async (
      directory: string | undefined,
      options: { anthropicKey?: string; openaiKey?: string; provider?: string; output?: string },
    ): Promise<void> => {
      let rootDirectory: string;

      // If no directory provided, show project history selection
      if (!directory) {
        const inquirerModule = await import('inquirer');
        const inquirer = inquirerModule.default;

        const historyChoices = getProjectChoices();
        const choices = [
          ...historyChoices,
          { name: '[Enter new path manually]', value: '__manual__' },
        ];

        if (choices.length === 1) {
          // No history, ask for manual input
          const { manualPath } = (await inquirer.prompt([
            {
              type: 'input',
              name: 'manualPath',
              message: 'Enter project directory path:',
              default: '.',
            },
          ])) as { manualPath: string };
          rootDirectory = path.resolve(process.cwd(), manualPath);
        } else {
          const { selectedPath } = (await inquirer.prompt([
            {
              type: 'list',
              name: 'selectedPath',
              message: 'Select a project to audit:',
              choices,
            },
          ])) as { selectedPath: string };

          if (selectedPath === '__manual__') {
            const { manualPath } = (await inquirer.prompt([
              {
                type: 'input',
                name: 'manualPath',
                message: 'Enter project directory path:',
                default: '.',
              },
            ])) as { manualPath: string };
            rootDirectory = path.resolve(process.cwd(), manualPath);
          } else {
            rootDirectory = selectedPath;
          }
        }
      } else {
        rootDirectory = path.resolve(process.cwd(), directory);
      }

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
      const availableAspects = getAvailableAspects(aiService);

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
        const rootPackageContent = await fs.readFile(path.join(rootDirectory, 'package.json'));
        rootPackageJson = JSON.parse(rootPackageContent.toString('utf-8')) as PackageJson;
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
            const packageContent = await fs.readFile(file);
            const parsedPackage = JSON.parse(packageContent.toString('utf-8')) as PackageJson;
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

        // When auditing root, ignore sub-project directories
        const subProjectIgnorePatterns = project.isRoot
          ? projectsToAudit
              .filter((p) => !p.isRoot)
              .map((p) => `${path.relative(project.path, p.path)}/**`)
          : [];

        // Scan for files in this project
        const files = await fg(['**/*'], {
          cwd: project.path,
          ignore: [
            '**/node_modules/**',
            '**/dist/**',
            '**/build/**',
            '**/.git/**',
            '**/coverage/**',
            '**/.idea/**',
            '**/.vscode/**',
            ...subProjectIgnorePatterns,
          ],
          dot: true,
        });

        // For root project in a monorepo, pass workspace paths to context so they can be ignored by aspects
        const workspacePaths = project.isRoot
          ? projectsToAudit.filter((p) => !p.isRoot).map((p) => path.relative(project.path, p.path))
          : [];

        const context = new FileSystemAuditContext(project.path, files, workspacePaths, aiService);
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
        const safeProjectName = project.name.replace(/[^a-z0-9]/gi, '-').toLowerCase();

        // If output filename is provided and we have multiple projects, we can't use the same filename for all.
        // In that case, we append the project name.
        if (outputFilename && projectsToAudit.length > 1) {
          const extension = path.extname(outputFilename);
          const base = path.basename(outputFilename, extension);
          outputFilename = `${base}-${safeProjectName}${extension}`;
        } else if (!outputFilename) {
          // Default naming convention with local timestamp
          const now = new Date();
          const year = now.getFullYear();
          const month = (now.getMonth() + 1).toString().padStart(2, '0');
          const day = now.getDate().toString().padStart(2, '0');
          const hours = now.getHours().toString().padStart(2, '0');
          const minutes = now.getMinutes().toString().padStart(2, '0');
          const seconds = now.getSeconds().toString().padStart(2, '0');

          const timestamp = `${year.toString()}-${month}-${day}-${hours}${minutes}${seconds}`;

          if (project.isRoot) {
            outputFilename = `${safeProjectName}-audit-${timestamp}.md`;
          } else {
            const safeParentName = (project.parentName || 'root')
              .replace(/[^a-z0-9]/gi, '-')
              .toLowerCase();
            outputFilename = `${safeParentName}-${safeProjectName}-audit-${timestamp}.md`;
          }
        }

        // Determine report directory structure
        // Root project: audit-reports/project-name/
        // Sub-project: audit-reports/parent-name/sub-project-name/
        let reportsDirectory: string;
        if (project.isRoot) {
          reportsDirectory = path.resolve(process.cwd(), 'audit-reports', safeProjectName);
        } else {
          const safeParentName = (project.parentName || 'root')
            .replace(/[^a-z0-9]/gi, '-')
            .toLowerCase();
          reportsDirectory = path.resolve(
            process.cwd(),
            'audit-reports',
            safeParentName,
            safeProjectName,
          );
        }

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

          // Add root project to history for future quick access
          if (project.isRoot) {
            addProjectToHistory(project.path, project.name);
          }
        } else {
          console.log(chalk.yellow(`Report generation cancelled for ${project.name}.`));
        }
      }
    },
  );

program.parse();
