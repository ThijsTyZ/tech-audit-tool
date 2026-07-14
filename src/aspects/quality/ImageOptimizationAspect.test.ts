import { describe, it, expect } from 'vitest';

import { ImageOptimizationAspect } from './ImageOptimizationAspect';
import { type AuditContext } from '../../types';

describe('ImageOptimizationAspect', () => {
  const aspect = new ImageOptimizationAspect();

  const mockContext = (
    files: ReadonlyArray<string>,
    fileContentMap: Record<string, string> = {},
    fileSizeMap: Record<string, number> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => {
        const content = fileContentMap[path];
        if (content === undefined) {
          throw new Error(`File not found: ${path}`);
        }
        return content;
      },
      fileExists: async (path: string) => fileContentMap[path] !== undefined,
      getFileSize: async (path: string) => {
        const size = fileSizeMap[path];
        if (size === undefined) {
          throw new Error(`File not found: ${path}`);
        }
        return size;
      },
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  const mockPullRequestContext = (
    files: ReadonlyArray<string>,
    changedFiles: ReadonlyArray<string>,
    diffContentMap: Record<string, string> = {},
    fileSizeMap: Record<string, number> = {},
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: true,
      readFile: async (path: string) => {
        const content = fileContentMap[path];
        if (content === undefined) {
          throw new Error(`File not found: ${path}`);
        }
        return content;
      },
      fileExists: async (path: string) => fileContentMap[path] !== undefined,
      getFileSize: async (path: string) => {
        const size = fileSizeMap[path];
        if (size === undefined) {
          throw new Error(`File not found: ${path}`);
        }
        return size;
      },
      getChangedFiles: async () => [...changedFiles],
      getDiff: async (path: string) => diffContentMap[path] ?? '',
    }) as unknown as AuditContext;

  const kilobytes = (amount: number): number => amount * 1024;

  describe('large raster assets', () => {
    it('should flag a raster asset above the size threshold', async () => {
      const context = mockContext(
        ['src/assets/hero.jpg'],
        {},
        { 'src/assets/hero.jpg': kilobytes(500) },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('Large image asset (500 KB)');
      expect(result.issues[0]?.severity).toBe('medium');
      expect(result.score).toBeLessThan(100);
    });

    it('should not flag small raster assets', async () => {
      const context = mockContext(
        ['src/assets/logo.png'],
        {},
        { 'src/assets/logo.png': kilobytes(20) },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
      expect(result.score).toBe(100);
    });

    it('should flag an oversized modern-format asset too', async () => {
      const context = mockContext(
        ['src/assets/photo.webp'],
        {},
        { 'src/assets/photo.webp': kilobytes(800) },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('Large image asset');
    });

    it('should not flag large vector (svg) assets', async () => {
      const context = mockContext(
        ['src/assets/diagram.svg'],
        {},
        { 'src/assets/diagram.svg': kilobytes(900) },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should scan assets in public/ but not in build output directories', async () => {
      const context = mockContext(
        ['public/banner.png', 'dist/banner.png', 'node_modules/lib/big.png'],
        {},
        {
          'public/banner.png': kilobytes(400),
          'dist/banner.png': kilobytes(400),
          'node_modules/lib/big.png': kilobytes(400),
        },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.filePath).toBe('public/banner.png');
    });

    it('should skip gitignored assets', async () => {
      const context = mockContext(
        ['uploads/photo.jpg'],
        { '.gitignore': 'uploads/' },
        { 'uploads/photo.jpg': kilobytes(400) },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });
  });

  describe('<img> without loading attribute', () => {
    it('should flag an <img> without a loading attribute', async () => {
      const context = mockContext(['src/Gallery.tsx'], {
        'src/Gallery.tsx': 'export const Gallery = () => <img src="/photo.jpg" alt="Photo" />;',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('<img> without loading attribute');
      expect(result.issues[0]?.line).toBe(1);
      expect(result.issues[0]?.recommendation).toContain('loading="lazy"');
    });

    it('should not flag an <img> with loading="lazy"', async () => {
      const context = mockContext(['src/Gallery.tsx'], {
        'src/Gallery.tsx': '<img src="/photo.jpg" alt="Photo" loading="lazy" />',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag an explicit loading="eager" choice', async () => {
      const context = mockContext(['src/Hero.tsx'], {
        'src/Hero.tsx': '<img src="/hero.jpg" alt="Hero" loading="eager" />',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag an <img> with fetchpriority (deliberate LCP choice)', async () => {
      const context = mockContext(['src/Hero.tsx'], {
        'src/Hero.tsx': '<img src="/hero.jpg" alt="Hero" fetchPriority="high" />',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag an inline data: URI image', async () => {
      const context = mockContext(['src/Icon.tsx'], {
        'src/Icon.tsx': '<img src="data:image/png;base64,iVBORw0KGgo=" alt="" />',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag a data: URI image in a JSX string expression', async () => {
      const context = mockContext(['src/Icon.tsx'], {
        'src/Icon.tsx': `<img src={'data:image/png;base64,iVBORw0KGgo='} alt="" />`,
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag a data: URI image in a JSX template literal', async () => {
      const context = mockContext(['src/Icon.tsx'], {
        'src/Icon.tsx': '<img src={`data:image/png;base64,iVBORw0KGgo=`} alt="" />',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should detect a multi-line <img> tag and report its starting line', async () => {
      const context = mockContext(['src/Card.tsx'], {
        'src/Card.tsx': [
          'const Card = () => (',
          '  <img',
          '    src="/card.png"',
          '    alt="Card"',
          '  />',
          ');',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.line).toBe(2);
    });
  });

  describe('modern image formats', () => {
    const rasterFiles = ['src/assets/a.png', 'src/assets/b.jpg', 'src/assets/c.jpeg'];
    const smallSizes = {
      'src/assets/a.png': kilobytes(10),
      'src/assets/b.jpg': kilobytes(10),
      'src/assets/c.jpeg': kilobytes(10),
    };

    it('should flag a project with several raster images and no modern formats', async () => {
      const context = mockContext(rasterFiles, {}, smallSizes);

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('No modern image formats');
    });

    it('should not flag when WebP assets exist', async () => {
      const context = mockContext(
        [...rasterFiles, 'src/assets/a.webp'],
        {},
        { ...smallSizes, 'src/assets/a.webp': kilobytes(5) },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag when markup offers modern formats via <picture>', async () => {
      const context = mockContext(
        [...rasterFiles, 'src/Hero.tsx'],
        {
          'src/Hero.tsx':
            '<picture><source type="image/webp" srcSet="/hero.webp" /><img src="/hero.jpg" alt="" loading="lazy" /></picture>',
        },
        smallSizes,
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag when an image-optimizing framework is a dependency', async () => {
      const context = mockContext(
        rasterFiles,
        { 'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }) },
        smallSizes,
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag a project with fewer raster images than the threshold', async () => {
      const context = mockContext(
        ['src/assets/favicon.png'],
        {},
        { 'src/assets/favicon.png': kilobytes(10) },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });
  });

  describe('pull request mode', () => {
    it('should flag an <img> added in a diff with its real line number', async () => {
      const diff = [
        'diff --git a/src/Gallery.tsx b/src/Gallery.tsx',
        '@@ -10,2 +10,3 @@',
        ' const existing = true;',
        '+<img src="/added.jpg" alt="Added" />',
        ' const other = false;',
      ].join('\n');
      const context = mockPullRequestContext(['src/Gallery.tsx'], ['src/Gallery.tsx'], {
        'src/Gallery.tsx': diff,
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('<img> without loading attribute');
      expect(result.issues[0]?.line).toBe(11);
    });

    it('should detect a multi-line <img> tag added as one contiguous block', async () => {
      const diff = [
        'diff --git a/src/Card.tsx b/src/Card.tsx',
        '@@ -5,2 +5,6 @@',
        ' const existing = true;',
        '+<img',
        '+  src="/card.png"',
        '+  alt="Card"',
        '+/>',
        ' const other = false;',
      ].join('\n');
      const context = mockPullRequestContext(['src/Card.tsx'], ['src/Card.tsx'], {
        'src/Card.tsx': diff,
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.line).toBe(6);
    });

    it('should not match an <img> across added lines from unrelated hunks', async () => {
      const diff = [
        'diff --git a/src/Strings.tsx b/src/Strings.tsx',
        '@@ -1,2 +1,3 @@',
        ' const first = 1;',
        "+const openTag = '<img';",
        ' const second = 2;',
        '@@ -20,2 +21,3 @@',
        ' const third = 3;',
        '+const closeTag = \'src="/x.jpg" />\';',
        ' const fourth = 4;',
      ].join('\n');
      const context = mockPullRequestContext(['src/Strings.tsx'], ['src/Strings.tsx'], {
        'src/Strings.tsx': diff,
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag an <img> that only appears in removed lines', async () => {
      const diff = [
        'diff --git a/src/Gallery.tsx b/src/Gallery.tsx',
        '@@ -10,3 +10,2 @@',
        ' const existing = true;',
        '-<img src="/removed.jpg" alt="Removed" />',
        ' const other = false;',
      ].join('\n');
      const context = mockPullRequestContext(['src/Gallery.tsx'], ['src/Gallery.tsx'], {
        'src/Gallery.tsx': diff,
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should flag a large asset added in the pull request', async () => {
      const context = mockPullRequestContext(
        ['public/new-hero.jpg'],
        ['public/new-hero.jpg'],
        {},
        { 'public/new-hero.jpg': kilobytes(600) },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('Large image asset');
    });

    it('should not run the modern-format check against unchanged raster images', async () => {
      const context = mockPullRequestContext(
        ['src/assets/a.png', 'src/assets/b.png', 'src/assets/c.png', 'src/Button.tsx'],
        ['src/Button.tsx'],
        { 'src/Button.tsx': 'diff --git a/src/Button.tsx b/src/Button.tsx' },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should flag missing modern formats for raster images added in the pull request', async () => {
      const rasterFiles = ['src/assets/a.png', 'src/assets/b.png', 'src/assets/c.png'];
      const context = mockPullRequestContext(
        rasterFiles,
        rasterFiles,
        {},
        {
          'src/assets/a.png': kilobytes(10),
          'src/assets/b.png': kilobytes(10),
          'src/assets/c.png': kilobytes(10),
        },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('No modern image formats');
    });

    it('should not flag missing modern formats when unchanged markup already offers them', async () => {
      const rasterFiles = ['src/assets/a.png', 'src/assets/b.png', 'src/assets/c.png'];
      const context = mockPullRequestContext(
        [...rasterFiles, 'src/Hero.tsx'],
        rasterFiles,
        {},
        {
          'src/assets/a.png': kilobytes(10),
          'src/assets/b.png': kilobytes(10),
          'src/assets/c.png': kilobytes(10),
        },
        {
          'src/Hero.tsx':
            '<picture><source type="image/webp" srcSet="/hero.webp" /><img src="/hero.jpg" alt="" loading="lazy" /></picture>',
        },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });
  });
});
