import { prisma } from './database';

export async function loadUsers(userIds: ReadonlyArray<string>): Promise<Array<unknown>> {
  return prisma.user.findMany({
    where: { id: { in: [...userIds] } },
    select: { id: true, name: true },
  });
}

export async function authorNames(postIds: ReadonlyArray<string>): Promise<Array<string>> {
  const posts = await prisma.post.findMany({
    where: { id: { in: [...postIds] } },
    select: { author: { select: { name: true } } },
  });
  return posts.map((post) => post.author.name);
}
