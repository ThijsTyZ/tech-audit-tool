import { prisma } from './database';

export async function loadUsers(userIds: ReadonlyArray<string>): Promise<Array<unknown>> {
  const users: Array<unknown> = [];
  for (const userId of userIds) {
    users.push(await prisma.user.findUnique({ where: { id: userId }, select: { name: true } }));
  }
  return users;
}

export function warmOrders(orderIds: ReadonlyArray<string>): void {
  orderIds.forEach(async (orderId) => {
    await prisma.order.findFirst({ where: { id: orderId }, select: { id: true } });
  });
}

export async function authorNames(posts: ReadonlyArray<{ readonly author: Promise<{ readonly name: string }> }>): Promise<Array<string>> {
  const names: Array<string> = [];
  for (const post of posts) {
    const author = await post.author;
    names.push(author.name);
  }
  return names;
}

export async function listCustomers(): Promise<Array<unknown>> {
  return prisma.customer.findMany({ where: { isActive: true } });
}

export async function latestInvoice(customerId: string): Promise<unknown> {
  return prisma.invoice.findFirst({ where: { customerId }, orderBy: { createdAt: 'desc' } });
}
