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
import { AIReadinessAspect } from '../aspects/AIReadinessAspect';
import { AnthropicService } from '../services/AnthropicService';
import { OpenAIService } from '../services/OpenAIService';
import { exit } from 'process';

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
  .action(async (directory: string, options) => {
    const projectRoot = path.resolve(process.cwd(), directory);
    console.log(chalk.blue(`Auditing project at: ${projectRoot}`));

    const anthropicKey = options.anthropicKey || process.env.ANTHROPIC_API_KEY;
    const openaiKey = options.openaiKey || process.env.OPENAI_API_KEY;
    const provider = options.provider || process.env.AI_PROVIDER;
    
    let aiService;

    if (provider === 'openai' && openaiKey) {
        aiService = new OpenAIService(openaiKey);
    } else if (provider === 'anthropic' && anthropicKey) {
        aiService = new AnthropicService(anthropicKey);
    } else if (anthropicKey) {
        // Default to Anthropic if available and no provider specified
        aiService = new AnthropicService(anthropicKey);
    } else if (openaiKey) {
        // Fallback to OpenAI
        aiService = new OpenAIService(openaiKey);
    } else {
        console.warn(chalk.yellow('Warning: No AI API Key provided (Anthropic or OpenAI). AI-powered aspects will be skipped.'));
        console.warn(chalk.yellow('Set ANTHROPIC_API_KEY or OPENAI_API_KEY in .env'));
    }

    // Scan for files
    const files = await fg(['**/*'], { 
      cwd: projectRoot, 
      ignore: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/.git/**'],
      dot: true 
    });
    
    const context = new FileSystemAuditContext(projectRoot, files, aiService);

    const runner = new AuditRunner();
    
    // Define available aspects
    const availableAspects = [
      { id: 'typescript', name: 'TypeScript Configuration', value: 'typescript', create: () => new TypeScriptAspect() },
      { id: 'eslint', name: 'ESLint Configuration', value: 'eslint', create: () => new EslintAspect() },
      { id: 'prettier', name: 'Prettier Configuration', value: 'prettier', create: () => new PrettierAspect() },
      { id: 'dependencies', name: 'Dependencies', value: 'dependencies', create: () => new DependenciesAspect() },
      { id: 'git-hooks', name: 'Git Hooks', value: 'git-hooks', create: () => new GitHooksAspect() },
      { id: 'complexity', name: 'Code Complexity', value: 'complexity', create: () => new ComplexityAspect() },
      { id: 'test-coverage', name: 'Test Coverage', value: 'test-coverage', create: () => new TestCoverageAspect() },
      { id: 'pipeline', name: 'CI/CD Pipeline', value: 'pipeline', create: () => new PipelineAspect() },
      { id: 'ai-readiness', name: 'AI Readiness', value: 'ai-readiness', create: () => new AIReadinessAspect() },
    ];

    // Add Documentation aspect if AI is available
    if (aiService) {
      availableAspects.push({ 
        id: 'documentation', 
        name: 'Documentation (AI)', 
        value: 'documentation', 
        create: () => new DocumentationAspect() 
      });
    }

    let selectedAspectIds: string[] = [];

    // 1. Check .env for ENABLED_ASPECTS
    if (process.env.ENABLED_ASPECTS) {
      const envAspects = process.env.ENABLED_ASPECTS.split(',').map(s => s.trim().toLowerCase());
      // Validate aspects
      selectedAspectIds = envAspects.filter(id => availableAspects.some(a => a.id === id));
      
      if (selectedAspectIds.length === 0) {
        console.warn(chalk.yellow('Warning: No valid aspects found in ENABLED_ASPECTS. Falling back to interactive selection.'));
      }
    }

    // 2. Interactive selection if no env var or invalid env var
    if (selectedAspectIds.length === 0) {
      const inquirer = (await import('inquirer')).default;
      const answers = await inquirer.prompt([
        {
          type: 'checkbox',
          name: 'aspects',
          message: 'Select aspects to audit:',
          choices: availableAspects.map(a => ({ name: a.name, value: a.value, checked: true })),
          validate: (answer: string[]) => {
            if (answer.length < 1) {
              return 'You must choose at least one aspect.';
            }
            return true;
          },
        },
      ]);
      selectedAspectIds = answers.aspects;
    }

    // Register selected aspects
    selectedAspectIds.forEach(id => {
      const aspect = availableAspects.find(a => a.id === id);
      if (aspect) {
        runner.registerAspect(aspect.create());
      }
    });

    const result = await runner.run(context);

    // Try to get project name from package.json
    try {
        const packageJson = JSON.parse(await context.readFile('package.json'));
        result.projectName = packageJson.name || 'Unknown Project';
    } catch (e) {
        // Ignore error
    }

    console.log(chalk.green('\nAudit Complete!'));
    console.log(chalk.bold(`Overall Score: ${result.overallScore}/100`));
    
    // Simple report output
    result.aspects.forEach(aspect => {
      console.log('\n' + chalk.cyan.bold(`${aspect.aspectName} (${aspect.score}/100)`));
      console.log(aspect.summary);
      if (aspect.issues.length > 0) {
        console.log(chalk.yellow('Issues:'));
        aspect.issues.forEach(issue => {
          const color = issue.severity === 'critical' ? chalk.red : issue.severity === 'high' ? chalk.redBright : chalk.white;
          console.log(color(`- [${issue.severity.toUpperCase()}] ${issue.message}`));
        });
      }
    });

    // Generate Report
    const { ReportGenerator } = await import('../core/ReportGenerator');
    const reportContent = ReportGenerator.generateMarkdown(result);
    
    let outputFilename = options.output;
    let outputPath: string;

    if (outputFilename) {
        outputPath = path.resolve(process.cwd(), outputFilename);
    } else {
        const reportsDir = path.resolve(process.cwd(), 'audit-reports');
        const fs = await import('fs/promises');
        try {
            await fs.mkdir(reportsDir, { recursive: true });
        } catch (e) {
            // Ignore if exists
        }
        outputFilename = `${result.projectName.replace(/[^a-z0-9]/gi, '-').toLowerCase()}-audit.md`;
        outputPath = path.join(reportsDir, outputFilename);
    }
    
    const fs = await import('fs/promises');
    
    let write = true;
    try {
        await fs.access(outputPath);
        // File exists, ask for confirmation
        const inquirer = (await import('inquirer')).default;
        const { overwrite } = await inquirer.prompt([
            {
                type: 'confirm',
                name: 'overwrite',
                message: `File ${outputFilename} already exists. Overwrite?`,
                default: false
            }
        ]);
        write = overwrite;
    } catch (e) {
        // File does not exist, proceed
    }

    if (write) {
        await fs.writeFile(outputPath, reportContent);
        console.log(chalk.green(`\nReport saved to: ${outputPath}`));
    } else {
        console.log(chalk.yellow('\nReport generation cancelled.'));
    }
  });

program.parse();
