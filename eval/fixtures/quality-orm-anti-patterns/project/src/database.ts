export declare const prisma: {
  readonly [model: string]: {
    findUnique(query: unknown): Promise<unknown>;
    findFirst(query: unknown): Promise<unknown>;
    findMany(query: unknown): Promise<Array<any>>;
  };
};
