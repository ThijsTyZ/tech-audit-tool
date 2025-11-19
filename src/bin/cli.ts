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
    
    // Register aspects
    runner.registerAspect(new TypeScriptAspect());
    runner.registerAspect(new EslintAspect());
    runner.registerAspect(new PrettierAspect());
    runner.registerAspect(new DependenciesAspect());
    
    if (aiService) {
        runner.registerAspect(new DocumentationAspect());
    }

    const result = await runner.run(context);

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
  });

program.parse();
