import { describe, it, expect } from 'vitest';

import { SqlMigrationQualityAspect } from './SqlMigrationQualityAspect';
import { type AuditContext } from '../../types';

describe('SqlMigrationQualityAspect', () => {
  const aspect = new SqlMigrationQualityAspect();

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
    }) as unknown as AuditContext;

  describe('destructive migrations without rollback', () => {
    it('flags a raw SQL destructive up-migration with no down sibling', async () => {
      const context = mockContext(['migrations/001_drop_legacy_up.sql'], {
        'migrations/001_drop_legacy_up.sql': 'DROP TABLE legacy_users;',
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('rollback'))).toBe(true);
      expect(result.score).toBeLessThan(100);
    });

    it('does not flag a raw SQL destructive migration with a down sibling', async () => {
      const context = mockContext(
        ['migrations/001_drop_legacy_up.sql', 'migrations/001_drop_legacy_down.sql'],
        {
          'migrations/001_drop_legacy_up.sql': 'DROP TABLE legacy_users;',
          'migrations/001_drop_legacy_down.sql': 'CREATE TABLE legacy_users (id INT);',
        },
      );

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('rollback'))).toBe(false);
    });

    it('flags a raw SQL ALTER TABLE ... DROP CONSTRAINT with no down sibling', async () => {
      const context = mockContext(['migrations/004_drop_fk_up.sql'], {
        'migrations/004_drop_fk_up.sql': 'ALTER TABLE orders DROP CONSTRAINT fk_orders_user;',
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('rollback'))).toBe(true);
    });

    it('flags a raw SQL DROP INDEX with no down sibling', async () => {
      const context = mockContext(['migrations/005_drop_index_up.sql'], {
        'migrations/005_drop_index_up.sql': 'DROP INDEX idx_orders_user_id;',
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('rollback'))).toBe(true);
    });

    it('flags a Knex migration whose up() drops a table with no down()', async () => {
      const context = mockContext(['migrations/20240101_drop_orders.js'], {
        'migrations/20240101_drop_orders.js': `
          exports.up = function (knex) {
            return knex.schema.dropTable('orders');
          };
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('rollback'))).toBe(true);
    });

    it('does not flag a Knex migration whose down() recreates the table', async () => {
      const context = mockContext(['migrations/20240101_drop_orders.js'], {
        'migrations/20240101_drop_orders.js': `
          exports.up = function (knex) {
            return knex.schema.dropTable('orders');
          };
          exports.down = function (knex) {
            return knex.schema.createTable('orders', (table) => {
              table.increments('id');
            });
          };
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('rollback'))).toBe(false);
    });
  });

  describe('missing indexes on foreign keys', () => {
    it('flags a raw SQL foreign key column with no index', async () => {
      const context = mockContext(['migrations/002_create_orders.sql'], {
        'migrations/002_create_orders.sql': `
          CREATE TABLE orders (
            id INT PRIMARY KEY,
            user_id INT,
            FOREIGN KEY (user_id) REFERENCES users(id)
          );
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('user_id'))).toBe(true);
    });

    it('does not take a FOREIGN KEY or CONSTRAINT table constraint for a column', async () => {
      const context = mockContext(['migrations/003_create_shipments.sql'], {
        'migrations/003_create_shipments.sql': `
          CREATE TABLE shipments (
            id INT PRIMARY KEY,
            order_id INT,
            carrier_id INT,
            FOREIGN KEY (order_id) REFERENCES orders(id),
            CONSTRAINT shipments_carrier_fk FOREIGN KEY (carrier_id) REFERENCES carriers(id)
          );
        `,
      });

      const result = await aspect.run(context);
      const foreignKeyIssues = result.issues.filter((issue) =>
        issue.message.startsWith('Foreign key column'),
      );
      expect(foreignKeyIssues.map((issue) => issue.message)).toEqual([
        'Foreign key column "order_id" has no apparent index in migrations/003_create_shipments.sql',
        'Foreign key column "carrier_id" has no apparent index in migrations/003_create_shipments.sql',
      ]);
    });

    it('does not flag a raw SQL foreign key column that has an index', async () => {
      const context = mockContext(['migrations/002_create_orders.sql'], {
        'migrations/002_create_orders.sql': `
          CREATE TABLE orders (
            id INT PRIMARY KEY,
            user_id INT,
            FOREIGN KEY (user_id) REFERENCES users(id)
          );
          CREATE INDEX idx_orders_user_id ON orders(user_id);
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('user_id'))).toBe(false);
    });

    it('flags a Knex foreign key column with no index', async () => {
      const context = mockContext(['migrations/20240102_create_orders.js'], {
        'migrations/20240102_create_orders.js': `
          exports.up = function (knex) {
            return knex.schema.createTable('orders', (table) => {
              table.increments('id');
              table.integer('user_id').unsigned().references('id').inTable('users');
            });
          };
          exports.down = function (knex) {
            return knex.schema.dropTable('orders');
          };
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('user_id'))).toBe(true);
    });

    it('does not flag a Knex foreign key column that has an index', async () => {
      const context = mockContext(['migrations/20240102_create_orders.js'], {
        'migrations/20240102_create_orders.js': `
          exports.up = function (knex) {
            return knex.schema.createTable('orders', (table) => {
              table.increments('id');
              table.integer('user_id').unsigned().references('id').inTable('users');
              table.index('user_id');
            });
          };
          exports.down = function (knex) {
            return knex.schema.dropTable('orders');
          };
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('user_id'))).toBe(false);
    });
  });

  describe('SELECT * usage', () => {
    it('flags SELECT * in a raw SQL file', async () => {
      const context = mockContext(['db/queries.sql'], {
        'db/queries.sql': 'SELECT * FROM users WHERE active = true;',
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('SELECT *'))).toBe(true);
    });

    it("flags an explicit select('*') call in application code", async () => {
      const context = mockContext(['src/db/orders.ts'], {
        'src/db/orders.ts': "knex('orders').select('*');",
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('SELECT *'))).toBe(true);
    });

    it('flags a SELECT * spread across multiple lines', async () => {
      const context = mockContext(['db/queries.sql'], {
        'db/queries.sql': 'SELECT *\nFROM users\nWHERE active = true;',
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('SELECT *'))).toBe(true);
    });

    it('does not flag queries that name specific columns', async () => {
      const context = mockContext(['db/queries.sql'], {
        'db/queries.sql': 'SELECT id, email FROM users WHERE active = true;',
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('SELECT *'))).toBe(false);
    });
  });

  describe('missing transactions around multi-statement writes', () => {
    it('flags multiple raw SQL write statements with no transaction', async () => {
      const context = mockContext(['migrations/003_backfill.sql'], {
        'migrations/003_backfill.sql': `
          INSERT INTO audit_log (event) VALUES ('backfill-start');
          UPDATE users SET migrated = true;
          DELETE FROM stale_users;
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('transaction'))).toBe(true);
    });

    it('does not flag multiple raw SQL write statements wrapped in a transaction', async () => {
      const context = mockContext(['migrations/003_backfill.sql'], {
        'migrations/003_backfill.sql': `
          BEGIN;
          INSERT INTO audit_log (event) VALUES ('backfill-start');
          UPDATE users SET migrated = true;
          DELETE FROM stale_users;
          COMMIT;
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('transaction'))).toBe(false);
    });

    it('flags multiple Knex write calls with no transaction wrapper', async () => {
      const context = mockContext(['migrations/20240103_backfill.js'], {
        'migrations/20240103_backfill.js': `
          exports.up = function (knex) {
            return knex('users').update({ migrated: true })
              .then(() => knex('stale_users').del());
          };
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('transaction'))).toBe(true);
    });

    it('does not flag Knex write calls wrapped in a transaction', async () => {
      const context = mockContext(['migrations/20240103_backfill.js'], {
        'migrations/20240103_backfill.js': `
          exports.up = function (knex) {
            return knex.transaction((trx) => {
              return trx('users').update({ migrated: true })
                .then(() => trx('stale_users').del());
            });
          };
        `,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('transaction'))).toBe(false);
    });
  });

  it('returns a perfect score and no issues for a clean project', async () => {
    const context = mockContext(
      ['migrations/001_create_users_up.sql', 'migrations/001_create_users_down.sql'],
      {
        'migrations/001_create_users_up.sql': `
          CREATE TABLE users (
            id INT PRIMARY KEY,
            email VARCHAR(255)
          );
        `,
        'migrations/001_create_users_down.sql': 'DROP TABLE users;',
      },
    );

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });
});
