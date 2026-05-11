import { describe, it, expect } from 'vitest';

import { AccessibilityAspect } from './AccessibilityAspect';
import { type AuditContext } from '../../types';

describe('AccessibilityAspect', () => {
  const aspect = new AccessibilityAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  describe('img without alt', () => {
    it('should detect <img> without alt attribute', async () => {
      const context = mockContext(['src/App.tsx'], {
        'src/App.tsx': '<img src="logo.png" />',
      });

      const result = await aspect.run(context);
      expect(result.score).toBeLessThan(100);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('<img>');
      expect(result.issues[0]?.message).toContain('alt');
    });

    it('should not flag <img> with alt attribute', async () => {
      const context = mockContext(['src/App.tsx'], {
        'src/App.tsx': '<img src="logo.png" alt="Company logo" />',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag <img> with empty alt (decorative)', async () => {
      const context = mockContext(['src/App.tsx'], {
        'src/App.tsx': '<img src="divider.png" alt="" />',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should detect multi-line <img> without alt', async () => {
      const context = mockContext(['src/Card.tsx'], {
        'src/Card.tsx': ['<img', '  src="photo.jpg"', '  className="card-image"', '/>'].join('\n'),
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('<img>');
    });

    it('should not flag multi-line <img> with alt', async () => {
      const context = mockContext(['src/Card.tsx'], {
        'src/Card.tsx': [
          '<img',
          '  src="photo.jpg"',
          '  alt="Profile photo"',
          '  className="card-image"',
          '/>',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });
  });

  describe('clickable non-interactive elements', () => {
    it('should detect <div> with onClick but no role or keyboard handler', async () => {
      const context = mockContext(['src/Menu.tsx'], {
        'src/Menu.tsx': '<div onClick={handleClick}>Click me</div>',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('Clickable <div>');
    });

    it('should detect <span> with onClick but no role or keyboard handler', async () => {
      const context = mockContext(['src/Tag.tsx'], {
        'src/Tag.tsx': '<span onClick={handleRemove}>×</span>',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('Clickable <span>');
    });

    it('should not flag <div> with onClick and role', async () => {
      const context = mockContext(['src/Menu.tsx'], {
        'src/Menu.tsx': '<div onClick={handleClick} role="button">Click me</div>',
      });

      const result = await aspect.run(context);
      const clickableIssues = result.issues.filter((issue) => issue.message.includes('Clickable'));
      expect(clickableIssues).toHaveLength(0);
    });

    it('should not flag <div> with onClick and onKeyDown', async () => {
      const context = mockContext(['src/Menu.tsx'], {
        'src/Menu.tsx': '<div onClick={handleClick} onKeyDown={handleKeyDown}>Click me</div>',
      });

      const result = await aspect.run(context);
      const clickableIssues = result.issues.filter((issue) => issue.message.includes('Clickable'));
      expect(clickableIssues).toHaveLength(0);
    });

    it('should not flag <div> without onClick', async () => {
      const context = mockContext(['src/Layout.tsx'], {
        'src/Layout.tsx': '<div className="container">Content</div>',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });
  });

  describe('positive tabIndex', () => {
    it('should detect positive tabIndex value', async () => {
      const context = mockContext(['src/Form.tsx'], {
        'src/Form.tsx': '<input tabIndex={5} />',
      });

      const result = await aspect.run(context);
      const tabIndexIssues = result.issues.filter((issue) => issue.message.includes('tabIndex'));
      expect(tabIndexIssues).toHaveLength(1);
      expect(tabIndexIssues[0]?.message).toContain('Positive tabIndex');
    });

    it('should not flag tabIndex={0}', async () => {
      const context = mockContext(['src/Form.tsx'], {
        'src/Form.tsx': '<div tabIndex={0}>Focusable</div>',
      });

      const result = await aspect.run(context);
      const tabIndexIssues = result.issues.filter((issue) => issue.message.includes('tabIndex'));
      expect(tabIndexIssues).toHaveLength(0);
    });

    it('should not flag tabIndex={-1}', async () => {
      const context = mockContext(['src/Modal.tsx'], {
        'src/Modal.tsx': '<div tabIndex={-1} ref={modalRef}>Modal</div>',
      });

      const result = await aspect.run(context);
      const tabIndexIssues = result.issues.filter((issue) => issue.message.includes('tabIndex'));
      expect(tabIndexIssues).toHaveLength(0);
    });

    it('should detect lowercase tabindex with quoted value in Vue template', async () => {
      const context = mockContext(['src/App.vue'], {
        'src/App.vue': '<template><input tabindex="5" /></template>',
      });

      const result = await aspect.run(context);
      const tabIndexIssues = result.issues.filter((issue) => issue.message.includes('tabIndex'));
      expect(tabIndexIssues).toHaveLength(1);
      expect(tabIndexIssues[0]?.message).toContain('Positive tabIndex');
    });

    it('should not flag lowercase tabindex="0"', async () => {
      const context = mockContext(['src/App.vue'], {
        'src/App.vue': "<template><div tabindex='0'>Focusable</div></template>",
      });

      const result = await aspect.run(context);
      const tabIndexIssues = result.issues.filter((issue) => issue.message.includes('tabIndex'));
      expect(tabIndexIssues).toHaveLength(0);
    });
  });

  describe('anchor without href', () => {
    it('should detect <a> with onClick but no href', async () => {
      const context = mockContext(['src/Nav.tsx'], {
        'src/Nav.tsx': '<a onClick={handleClick}>Go somewhere</a>',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('<a>');
      expect(result.issues[0]?.message).toContain('href');
    });

    it('should detect <a> with onClick and href="#"', async () => {
      const context = mockContext(['src/Nav.tsx'], {
        'src/Nav.tsx': '<a href="#" onClick={handleClick}>Go somewhere</a>',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('<a>');
    });

    it('should not flag <a> with onClick and valid href', async () => {
      const context = mockContext(['src/Nav.tsx'], {
        'src/Nav.tsx': '<a href="/about" onClick={handleClick}>About</a>',
      });

      const result = await aspect.run(context);
      const anchorIssues = result.issues.filter((issue) => issue.message.includes('<a>'));
      expect(anchorIssues).toHaveLength(0);
    });

    it('should not flag <a> without onClick', async () => {
      const context = mockContext(['src/Nav.tsx'], {
        'src/Nav.tsx': '<a href="/about">About</a>',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
    });

    it('should not flag <a> with onClick and hash anchor href', async () => {
      const context = mockContext(['src/Nav.tsx'], {
        'src/Nav.tsx': '<a href="#section" onClick={handleClick}>Go to section</a>',
      });

      const result = await aspect.run(context);
      const anchorIssues = result.issues.filter((issue) => issue.message.includes('<a>'));
      expect(anchorIssues).toHaveLength(0);
    });

    it('should not flag <a> with onClick and JSX href expression', async () => {
      const context = mockContext(['src/Nav.tsx'], {
        'src/Nav.tsx': '<a href={link} onClick={handleClick}>Dynamic link</a>',
      });

      const result = await aspect.run(context);
      const anchorIssues = result.issues.filter((issue) => issue.message.includes('<a>'));
      expect(anchorIssues).toHaveLength(0);
    });

    it('should detect <a> with onClick and whitespace-only href', async () => {
      const context = mockContext(['src/Nav.tsx'], {
        'src/Nav.tsx': '<a href=" " onClick={handleClick}>Bad link</a>',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('<a>');
    });
  });

  describe('general behavior', () => {
    it('should return clean score when no issues found', async () => {
      const context = mockContext(['src/App.tsx'], {
        'src/App.tsx': [
          '<img src="logo.png" alt="Logo" />',
          '<button onClick={handleClick}>Click</button>',
          '<a href="/about">About</a>',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      expect(result.score).toBe(100);
      expect(result.issues).toHaveLength(0);
      expect(result.summary).toContain('No accessibility issues');
    });

    it('should ignore non-component files', async () => {
      const context = mockContext(['src/utils.ts', 'src/config.json'], {
        'src/utils.ts': '<img src="logo.png" />',
        'src/config.json': '{}',
      });

      const result = await aspect.run(context);
      expect(result.score).toBe(100);
      expect(result.issues).toHaveLength(0);
    });

    it('should scan .vue files', async () => {
      const context = mockContext(['src/App.vue'], {
        'src/App.vue': '<template><img src="logo.png" /></template>',
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('<img>');
    });

    it('should detect multiple issues in one file', async () => {
      const context = mockContext(['src/Page.tsx'], {
        'src/Page.tsx': [
          '<img src="hero.jpg" />',
          '<div onClick={handleClick}>Click me</div>',
          '<input tabIndex={3} />',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(4);
      expect(result.score).toBeLessThan(100);
    });

    it('should work in PR mode', async () => {
      const context: AuditContext = {
        projectRoot: '/test',
        files: [],
        isPullRequestMode: true,
        getChangedFiles: async () => ['src/Hero.tsx'],
        getDiff: async () => '+<img src="hero.jpg" />',
        readFile: async () => '',
        fileExists: async () => false,
      } as unknown as AuditContext;

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('<img>');
    });

    it('should return correct summary with issues', async () => {
      const context = mockContext(['src/App.tsx'], {
        'src/App.tsx': '<img src="a.png" />\n<img src="b.png" />',
      });

      const result = await aspect.run(context);
      expect(result.summary).toContain('2 accessibility issue(s)');
    });
  });
});
