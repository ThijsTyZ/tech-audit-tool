import fs from 'node:fs/promises';
import path from 'node:path';

export interface LargeRepositoryOptions {
  /** Source files to generate. */
  readonly fileCount: number;
  /** Source files per directory; directories nest three levels deep. Defaults to 50. */
  readonly filesPerDirectory?: number;
}

/** Files written in parallel; bounded so a 50k-file run does not exhaust file handles. */
const writeConcurrency = 64;

/** The relative path of source file `position`, e.g. `src/m3/f12/feature7/file2.ts`. */
export function sourceFilePath(position: number, filesPerDirectory: number): string {
  const directory = Math.floor(position / filesPerDirectory);
  const segments = [
    `m${Math.floor(directory / 100).toString()}`,
    `f${Math.floor((directory % 100) / 10).toString()}`,
    `feature${(directory % 10).toString()}`,
  ];
  const extension = position % 5 === 0 ? 'tsx' : 'ts';
  return path.posix.join('src', ...segments, `file${position.toString()}.${extension}`);
}

/**
 * A small but realistic module: typed functions, a class, a magic number and now and then a
 * to-do comment or a cast, so the static aspects have something to find on every file.
 */
export function sourceFileContent(position: number): string {
  const name = `Module${position.toString()}`;
  const lines = [
    `import { type Item } from '../shared/types';`,
    '',
    `export interface ${name}Options {`,
    '  readonly limit: number;',
    '  readonly label: string;',
    '}',
    '',
    `export function filter${name}(items: ReadonlyArray<Item>, options: ${name}Options): ReadonlyArray<Item> {`,
    '  return items.filter((item) => item.value < options.limit).slice(0, 25);',
    '}',
    '',
    `export class ${name}Store {`,
    '  private readonly entries = new Map<string, Item>();',
    '',
    '  public add(item: Item): void {',
    '    this.entries.set(item.id, item);',
    '  }',
    '',
    '  public total(): number {',
    '    let sum = 0;',
    '    for (const item of this.entries.values()) sum += item.value * 1.21;',
    '    return sum;',
    '  }',
    '}',
  ];
  if (position % 7 === 0) lines.push('', '// TODO: replace the hard-coded VAT rate');
  if (position % 11 === 0) {
    lines.push('', `export const raw${name} = JSON.parse('{}') as unknown as Item;`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Writes a synthetic TypeScript project with `fileCount` source files into `root`, for the
 * large-repository performance test (`npm run perf:large-repo`). Content is deterministic, so
 * runs are comparable, and generated per batch, so the generator itself stays small in memory.
 */
export async function generateLargeRepository(
  root: string,
  options: LargeRepositoryOptions,
): Promise<void> {
  const filesPerDirectory = options.filesPerDirectory ?? 50;
  const packageJson = {
    name: 'synthetic-large-repository',
    version: '1.0.0',
    private: true,
    devDependencies: { typescript: '^5.0.0' },
  };
  const tsconfig = { compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext' } };
  await fs.mkdir(path.join(root, 'src/shared'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'package.json'),
    `${JSON.stringify(packageJson, undefined, 2)}\n`,
  );
  await fs.writeFile(
    path.join(root, 'tsconfig.json'),
    `${JSON.stringify(tsconfig, undefined, 2)}\n`,
  );
  await fs.writeFile(
    path.join(root, 'src/shared/types.ts'),
    'export interface Item {\n  readonly id: string;\n  readonly value: number;\n}\n',
  );

  for (let start = 0; start < options.fileCount; start += writeConcurrency) {
    const end = Math.min(start + writeConcurrency, options.fileCount);
    const positions = Array.from({ length: end - start }, (_, offset) => start + offset);
    await Promise.all(
      positions.map(async (position) => {
        const filePath = path.join(root, sourceFilePath(position, filesPerDirectory));
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, sourceFileContent(position), 'utf8');
      }),
    );
  }
}
