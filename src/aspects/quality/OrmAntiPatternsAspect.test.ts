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
});
