import { describe, it, expect } from 'vitest';

import { PrimitiveObsessionAspect } from './PrimitiveObsessionAspect';
import { type AuditContext } from '../../types';

describe('PrimitiveObsessionAspect', () => {
  it('should detect primitive obsession for IDs', async () => {
    const aspect = new PrimitiveObsessionAspect();
    const context = {
      projectRoot: '/test',
      files: ['/test/user.ts'],
      readFile: async () =>
        Promise.resolve(`
        interface User {
          id: string;
          otherId: number;
        }
      `),
    } as unknown as AuditContext;

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]?.message).toContain('ID typed as string or number');
    expect(result.score).toBeLessThan(100);
  });

  it('should detect primitive obsession for Emails', async () => {
    const aspect = new PrimitiveObsessionAspect();
    const context = {
      projectRoot: '/test',
      files: ['/test/email.ts'],
      readFile: async () =>
        Promise.resolve(`
        interface User {
          email: string;
          contactEmail: string;
        }
      `),
    } as unknown as AuditContext;

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]?.message).toContain('Email typed as string');
  });

  it('should detect primitive obsession for URLs', async () => {
    const aspect = new PrimitiveObsessionAspect();
    const context = {
      projectRoot: '/test',
      files: ['/test/config.ts'],
      readFile: async () =>
        Promise.resolve(`
        const config = {
          url: string;
          websiteUrl: string;
        };
      `),
    } as unknown as AuditContext;

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]?.message).toContain('URL typed as string');
  });

  it('should detect primitive obsession for UUIDs', async () => {
    const aspect = new PrimitiveObsessionAspect();
    const context = {
      projectRoot: '/test',
      files: ['/test/uuid.ts'],
      readFile: async () =>
        Promise.resolve(`
        function generate(uuid: string) {}
      `),
    } as unknown as AuditContext;

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('UUID typed as string');
  });

  it('should ignore string literals and comments', async () => {
    const aspect = new PrimitiveObsessionAspect();
    const context = {
      projectRoot: '/test',
      files: ['/test/safe.ts'],
      readFile: async () =>
        Promise.resolve(`
        // id: string
        /* email: string */
        const s = "url: string";
      `),
    } as unknown as AuditContext;

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });
});
