#!/usr/bin/env node
import { Command } from 'commander';
import path from 'path';
import chalk from 'chalk';
import fg from 'fast-glob';
import { AuditRunner } from '../core/AuditRunner';
import { FileSystemAuditContext } from '../core/AuditContext';
import { TypeScriptAspect } from '../aspects/TypeScriptAspect';
import { EslintAspect } from '../aspects/EslintAspect';
import { PrettierAspect } from '../aspects/PrettierAspect';
import { DependenciesAspect } from '../aspects/DependenciesAspect';

const program = new Command();

program
  .name('tech-audit')
  .description('AI-powered tech audit tool for frontend projects')
  .version('1.0.0')
  .argument('[directory]', 'Directory to audit', '.')
  .action(async (directory: string) => {
    const projectRoot = path.resolve(process.cwd(), directory);
    console.log(chalk.blue(`Auditing project at: ${projectRoot}`));

    // Scan for files
    const files = await fg(['**/*'], { 
      cwd: projectRoot, 
      ignore: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/.git/**'],
      dot: true 
    });
    
    const context = new FileSystemAuditContext(projectRoot, files);

    const runner = new AuditRunner();
    
    // Register aspects
    runner.registerAspect(new TypeScriptAspect());
    runner.registerAspect(new EslintAspect());
    runner.registerAspect(new PrettierAspect());
    runner.registerAspect(new DependenciesAspect());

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
