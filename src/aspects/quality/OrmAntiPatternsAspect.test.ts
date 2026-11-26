import { describe, it, expect } from 'vitest';

import { OrmAntiPatternsAspect } from './OrmAntiPatternsAspect';
import { type AuditContext } from '../../types';

describe('OrmAntiPatternsAspect', () => {
  const aspect = new OrmAntiPatternsAspect();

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

  it('should detect a Prisma query inside a for-of loop (N+1)', async () => {
    const context = mockContext(['src/users.ts'], {
      'src/users.ts': [
        'async function loadUsers(userIds) {',
        '  const users = [];',
        '  for (const userId of userIds) {',
        '    const user = await prisma.user.findUnique({ where: { id: userId } });',
        '    users.push(user);',
        '  }',
        '  return users;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const n1Issue = result.issues.find((issue) => issue.message.includes('N+1'));
    expect(n1Issue).toBeDefined();
    expect(n1Issue?.line).toBe(4);
  });

  it('scans a long callback line in linear time', async () => {
    // The previous callback-parameter regex backtracked quadratically here (~30s at this size).
    const context = mockContext(['src/orders.ts'], {
      'src/orders.ts': `orderIds.forEach(${'a'.repeat(50_000)}`,
    });

    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should detect a Sequelize query inside a .forEach loop (N+1)', async () => {
    const context = mockContext(['src/orders.ts'], {
      'src/orders.ts': [
        'async function loadOrders(orderIds) {',
        '  orderIds.forEach(async (orderId) => {',
        '    const order = await Order.findOne({ where: { id: orderId } });',
        '    console.log(order);',
        '  });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const n1Issue = result.issues.find((issue) => issue.message.includes('N+1'));
    expect(n1Issue).toBeDefined();
  });

  it('should detect a lazy relation awaited on the loop variable (TypeORM)', async () => {
    const context = mockContext(['src/orders.ts'], {
      'src/orders.ts': [
        'async function loadItems(orders) {',
        '  for (const order of orders) {',
        '    const items = await order.items;',
        '    console.log(items.length);',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const lazyIssue = result.issues.find((issue) => issue.message.includes('Lazy relation'));
    expect(lazyIssue).toBeDefined();
    expect(lazyIssue?.message).toContain('"items"');
    expect(lazyIssue?.message).toContain('"order"');
  });

  it('should flag a findMany call without select/attributes scoping', async () => {
    const context = mockContext(['src/products.ts'], {
      'src/products.ts': [
        'async function loadActiveProducts() {',
        '  return prisma.product.findMany({ where: { active: true } });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const scopingIssue = result.issues.find((issue) => issue.message.includes('field scoping'));
    expect(scopingIssue).toBeDefined();
    expect(scopingIssue?.severity).toBe('low');
  });

  it('should not flag a batched query with select scoping outside a loop', async () => {
    const context = mockContext(['src/users.ts'], {
      'src/users.ts': [
        'async function loadUsers(userIds) {',
        '  return prisma.user.findMany({',
        '    where: { id: { in: userIds } },',
        '    select: { id: true, name: true },',
        '  });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });

  it('should not flag a query call outside of any loop', async () => {
    const context = mockContext(['src/users.ts'], {
      'src/users.ts': [
        'async function loadUser(userId) {',
        '  return prisma.user.findUnique({ where: { id: userId }, select: { id: true } });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues.find((issue) => issue.message.includes('N+1'))).toBeUndefined();
  });

  it('should return score 100 and no issues for clean code', async () => {
    const context = mockContext(['src/clean.ts'], {
      'src/clean.ts': [
        'async function loadUsersById(userIds) {',
        '  return prisma.user.findMany({',
        '    where: { id: { in: userIds } },',
        '    select: { id: true, name: true },',
        '  });',
        '}',
        '',
        'function sum(items) {',
        '  return items.reduce((total, item) => total + item.value, 0);',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect a Sequelize findAll call inside a loop (N+1)', async () => {
    const context = mockContext(['src/products.ts'], {
      'src/products.ts': [
        'async function loadProducts(categories) {',
        '  for (const category of categories) {',
        '    const products = await Product.findAll({ where: { categoryId: category.id } });',
        '    console.log(products);',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const n1Issue = result.issues.find((issue) => issue.message.includes('N+1'));
    expect(n1Issue).toBeDefined();
    expect(n1Issue?.line).toBe(3);
  });

  it('should not flag an ordinary awaited method call on the loop variable as a lazy relation', async () => {
    const context = mockContext(['src/orders.ts'], {
      'src/orders.ts': [
        'async function saveAll(orders) {',
        '  for (const order of orders) {',
        '    await order.save();',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues.find((issue) => issue.message.includes('Lazy relation'))).toBeUndefined();
  });

  it('should detect a query inside a single-line brace-less arrow callback (N+1)', async () => {
    const context = mockContext(['src/users.ts'], {
      'src/users.ts': [
        'async function loadUsers(ids) {',
        '  return ids.map(async (id) => await prisma.user.findUnique({ where: { id } }));',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const n1Issue = result.issues.find((issue) => issue.message.includes('N+1'));
    expect(n1Issue).toBeDefined();
    expect(n1Issue?.line).toBe(2);
  });

  it('should not treat code after a brace-less for-loop statement as inside the loop', async () => {
    const context = mockContext(['src/setup.ts'], {
      'src/setup.ts': [
        'async function setup(ids) {',
        '  for (const id of ids) markSeen(id);',
        '  const user = await prisma.user.findUnique({ where: { id: 1 }, select: { id: true } });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues.find((issue) => issue.message.includes('N+1'))).toBeUndefined();
  });

  describe('pull request mode', () => {
    const mockPrContext = (
      files: Array<string>,
      fileContentMap: Record<string, string>,
      diff: string,
    ): AuditContext =>
      ({
        projectRoot: '/test',
        files: [],
        isPullRequestMode: true,
        readFile: async (path: string) => fileContentMap[path] ?? '',
        fileExists: async () => false,
        getChangedFiles: async () => files,
        getDiff: async () => diff,
      }) as unknown as AuditContext;

    it('only reports N+1 issues within the changed line ranges, using real file line numbers', async () => {
      const content = [
        'async function loadOld(ids) {',
        '  for (const id of ids) {',
        '    const old = await prisma.old.findUnique({ where: { id } });',
        '  }',
        '}',
        '',
        'async function loadNew(ids) {',
        '  for (const id of ids) {',
        '    const item = await prisma.item.findUnique({ where: { id } });',
        '  }',
        '}',
      ].join('\n');

      const diff = [
        'diff --git a/src/queries.ts b/src/queries.ts',
        '--- a/src/queries.ts',
        '+++ b/src/queries.ts',
        '@@ -6,0 +7,5 @@',
        '+async function loadNew(ids) {',
        '+  for (const id of ids) {',
        '+    const item = await prisma.item.findUnique({ where: { id } });',
        '+  }',
        '+}',
      ].join('\n');

      const context = mockPrContext(['src/queries.ts'], { 'src/queries.ts': content }, diff);
      const result = await aspect.run(context);

      const n1Issues = result.issues.filter((issue) => issue.message.includes('N+1'));
      expect(n1Issues).toHaveLength(1);
      expect(n1Issues[0]?.line).toBe(9);
    });
  });
});
