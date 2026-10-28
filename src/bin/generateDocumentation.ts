#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { getAvailableAspects } from '../config/aspects';
import {
  buildAspectSidebar,
  documentRegisteredAspects,
  findMissingAspectPages,
  findOrphanExtensions,
  renderAspectIndex,
  renderAspectPage,
} from '../documentation/aspectDocumentation';

const documentationDirectory = path.resolve(process.cwd(), 'docs');
const pagesDirectory = path.join(documentationDirectory, 'aspects');
const extensionsDirectory = path.join(documentationDirectory, 'extensions', 'aspects');
const sidebarFile = path.join(documentationDirectory, '.vitepress', 'aspectSidebar.generated.json');

async function listMarkdownIds(directory: string): Promise<Array<string>> {
  let entries: Array<string>;
  try {
    entries = await readdir(directory);
  } catch {
    return [];
  }
  return entries.filter((entry) => entry.endsWith('.md')).map((entry) => entry.slice(0, -3));
}

async function readExtensions(): Promise<ReadonlyMap<string, string>> {
  const extensions = new Map<string, string>();
  for (const id of await listMarkdownIds(extensionsDirectory)) {
    extensions.set(id, await readFile(path.join(extensionsDirectory, `${id}.md`), 'utf8'));
  }
  return extensions;
}

async function generateDocumentation(): Promise<void> {
  const allAspects = getAvailableAspects({});
  const extensions = await readExtensions();

  const orphanExtensions = findOrphanExtensions(allAspects, [...extensions.keys()]);
  if (orphanExtensions.length > 0) {
    throw new Error(
      `Extension files without a registered aspect in docs/extensions/aspects: ${orphanExtensions.join(', ')}`,
    );
  }

  const documentedAspects = documentRegisteredAspects(extensions);

  // Start from an empty directory so pages of removed aspects do not linger.
  await rm(pagesDirectory, { recursive: true, force: true });
  await mkdir(pagesDirectory, { recursive: true });
  await Promise.all(
    documentedAspects.map((aspect) =>
      writeFile(
        path.join(pagesDirectory, `${aspect.metadata.id}.md`),
        renderAspectPage(aspect),
        'utf8',
      ),
    ),
  );
  await writeFile(
    path.join(pagesDirectory, 'index.md'),
    renderAspectIndex(documentedAspects),
    'utf8',
  );
  await mkdir(path.dirname(sidebarFile), { recursive: true });
  await writeFile(
    sidebarFile,
    `${JSON.stringify(buildAspectSidebar(documentedAspects), undefined, 2)}\n`,
    'utf8',
  );

  const missingPages = findMissingAspectPages(
    allAspects,
    new Set(await listMarkdownIds(pagesDirectory)),
  );
  if (missingPages.length > 0) {
    throw new Error(`Registered aspects without a docs page: ${missingPages.join(', ')}`);
  }

  console.log(
    chalk.green(
      `Generated ${documentedAspects.length.toString()} aspect pages in ${path.relative(process.cwd(), pagesDirectory)}`,
    ),
  );
}

const program = new Command();

program
  .name('generate-documentation')
  .description(
    'Generate one docs page per registered aspect into docs/aspects and the aspect sidebar',
  )
  .action(async (): Promise<void> => {
    try {
      await generateDocumentation();
    } catch (error: unknown) {
      console.error(
        chalk.red('Docs generation failed:'),
        error instanceof Error ? error.message : error,
      );
      process.exitCode = 1;
    }
  });

program.parse();
