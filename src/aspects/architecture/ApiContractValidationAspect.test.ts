import { describe, it, expect } from 'vitest';

import { ApiContractValidationAspect } from './ApiContractValidationAspect';
import { type AuditContext } from '../../types';

describe('ApiContractValidationAspect', () => {
  const aspect = new ApiContractValidationAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    overrides: Partial<AuditContext> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
      ...overrides,
    }) as unknown as AuditContext;

  it('skips with a perfect score when no contract is present', async () => {
    const context = mockContext(['/test/src/index.ts'], {
      '/test/src/index.ts': 'export const value = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('No OpenAPI/Swagger or GraphQL schema contract detected');
  });

  describe('OpenAPI', () => {
    const openApiYaml = [
      'openapi: 3.0.0',
      'info:',
      '  title: Test API',
      '  version: 1.0.0',
      'paths:',
      '  /users:',
      '    get:',
      '      responses:',
      "        '200':",
      '          description: OK',
      '  /users/{id}:',
      '    delete:',
      '      summary: missing responses',
    ].join('\n');

    it('flags an operation with no responses and route/contract drift in both directions', async () => {
      const routesTs = [
        "app.get('/users', (req, res) => { res.send([]); });",
        "app.post('/users', (req, res) => { res.send({}); });",
      ].join('\n');

      const context = mockContext(['/test/openapi.yaml', '/test/src/routes.ts'], {
        '/test/openapi.yaml': openApiYaml,
        '/test/src/routes.ts': routesTs,
      });

      const result = await aspect.run(context);

      const missingResponses = result.issues.find((issue) =>
        issue.message.includes('no responses defined'),
      );
      expect(missingResponses).toBeDefined();
      expect(missingResponses?.message).toContain('DELETE /users/{id}');

      const codeNotInContract = result.issues.find((issue) =>
        issue.message.includes('implemented but missing from the OpenAPI contract'),
      );
      expect(codeNotInContract).toBeDefined();
      expect(codeNotInContract?.message).toContain('POST /users');

      const contractNotInCode = result.issues.find((issue) =>
        issue.message.includes('no matching route was found in code'),
      );
      expect(contractNotInCode).toBeDefined();
      expect(contractNotInCode?.message).toContain('DELETE /users/{id}');
    });

    it('reports no issues for a matching, well-formed contract', async () => {
      const cleanYaml = [
        'openapi: 3.0.0',
        'info:',
        '  title: Clean API',
        '  version: 1.0.0',
        'paths:',
        '  /users:',
        '    get:',
        '      responses:',
        "        '200':",
        '          description: OK',
        '  /users/{id}:',
        '    delete:',
        '      responses:',
        "        '204':",
        '          description: No Content',
      ].join('\n');
      const routesTs = ["app.get('/users', handler);", "app.delete('/users/:id', handler);"].join(
        '\n',
      );

      const context = mockContext(['/test/openapi.yaml', '/test/src/routes.ts'], {
        '/test/openapi.yaml': cleanYaml,
        '/test/src/routes.ts': routesTs,
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
      expect(result.score).toBe(100);
    });

    it('flags a contract file that fails to parse', async () => {
      const context = mockContext(['/test/openapi.yaml'], {
        '/test/openapi.yaml': 'openapi: 3.0.0\n  bad: [indent',
      });

      const result = await aspect.run(context);
      const parseIssue = result.issues.find((issue) =>
        issue.message.includes('could not be parsed'),
      );
      expect(parseIssue).toBeDefined();
      expect(parseIssue?.severity).toBe('high');
    });

    it('detects a removed path in PR mode as a breaking change', async () => {
      const finalYaml = [
        'openapi: 3.0.0',
        'info:',
        '  title: Test API',
        '  version: 1.0.0',
        'paths:',
        '  /users:',
        '    get:',
        '      responses:',
        "        '200':",
        '          description: OK',
      ].join('\n');

      const diff = [
        'diff --git a/openapi.yaml b/openapi.yaml',
        '--- a/openapi.yaml',
        '+++ b/openapi.yaml',
        '@@ -1,11 +1,6 @@',
        ' openapi: 3.0.0',
        ' info:',
        '   title: Test API',
        '   version: 1.0.0',
        ' paths:',
        '-  /legacy:',
        '-    get:',
        '-      responses:',
        "-        '200':",
        '-          description: OK',
        '   /users:',
        '     get:',
        '       responses:',
        "         '200':",
        '           description: OK',
      ].join('\n');

      const context = mockContext(
        ['/test/openapi.yaml'],
        { '/test/openapi.yaml': finalYaml },
        {
          isPullRequestMode: true,
          getChangedFiles: async () => ['/test/openapi.yaml'],
          getDiff: async () => diff,
        },
      );

      const result = await aspect.run(context);
      const breakingChange = result.issues.find((issue) => issue.message.includes('removed path'));
      expect(breakingChange).toBeDefined();
      expect(breakingChange?.message).toContain('/legacy');
      expect(breakingChange?.severity).toBe('high');
    });

    it('detects a removed path in a JSON contract in PR mode', async () => {
      const finalJson = JSON.stringify(
        {
          openapi: '3.0.0',
          info: { title: 'Test API', version: '1.0.0' },
          paths: { '/users': { get: { responses: { '200': { description: 'OK' } } } } },
        },
        null,
        2,
      );

      const diff = [
        'diff --git a/openapi.json b/openapi.json',
        '--- a/openapi.json',
        '+++ b/openapi.json',
        '@@ -3,6 +3,10 @@',
        '   "info": { "title": "Test API", "version": "1.0.0" },',
        '   "paths": {',
        '-    "/legacy": {',
        '-      "get": { "responses": { "200": { "description": "OK" } } }',
        '-    },',
        '     "/users": {',
        '       "get": { "responses": { "200": { "description": "OK" } } }',
        '     }',
      ].join('\n');

      const context = mockContext(
        ['/test/openapi.json'],
        { '/test/openapi.json': finalJson },
        {
          isPullRequestMode: true,
          getChangedFiles: async () => ['/test/openapi.json'],
          getDiff: async () => diff,
        },
      );

      const result = await aspect.run(context);
      const breakingChange = result.issues.find((issue) => issue.message.includes('removed path'));
      expect(breakingChange).toBeDefined();
      expect(breakingChange?.message).toContain('/legacy');
    });
  });

  describe('GraphQL', () => {
    const schemaGraphql = [
      'type Query {',
      '  users: [User!]!',
      '  orphanField: String',
      '}',
      '',
      'type Mutation {',
      '  createUser(name: String!): User!',
      '}',
      '',
      'type User {',
      '  id: ID!',
      '  name: String!',
      '}',
    ].join('\n');

    it('flags a schema field with no resolver and a stale resolver not in the schema', async () => {
      const resolversTs = [
        'const resolvers = {',
        '  Query: {',
        '    users: () => [],',
        '    staleField: () => null,',
        '  },',
        '  Mutation: {',
        '    createUser: () => null,',
        '  },',
        '};',
      ].join('\n');

      const context = mockContext(['/test/schema.graphql', '/test/src/resolvers.ts'], {
        '/test/schema.graphql': schemaGraphql,
        '/test/src/resolvers.ts': resolversTs,
      });

      const result = await aspect.run(context);

      const missingResolver = result.issues.find((issue) =>
        issue.message.includes('no matching resolver was found'),
      );
      expect(missingResolver).toBeDefined();
      expect(missingResolver?.message).toContain('Query.orphanField');

      const staleResolver = result.issues.find((issue) =>
        issue.message.includes('not present in the GraphQL schema'),
      );
      expect(staleResolver).toBeDefined();
      expect(staleResolver?.message).toContain('Query.staleField');
    });

    it('reports no issues when resolvers match the schema exactly', async () => {
      const cleanSchema = ['type Query {', '  users: [User!]!', '}'].join('\n');
      const resolversTs = [
        'const resolvers = {',
        '  Query: {',
        '    users: () => [],',
        '  },',
        '};',
      ].join('\n');

      const context = mockContext(['/test/schema.graphql', '/test/src/resolvers.ts'], {
        '/test/schema.graphql': cleanSchema,
        '/test/src/resolvers.ts': resolversTs,
      });

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
      expect(result.score).toBe(100);
    });

    it('detects a removed field in PR mode as a breaking change', async () => {
      const finalSchema = ['type Query {', '  users: [User!]!', '}'].join('\n');
      const diff = [
        'diff --git a/schema.graphql b/schema.graphql',
        '--- a/schema.graphql',
        '+++ b/schema.graphql',
        '@@ -1,4 +1,3 @@',
        ' type Query {',
        '   users: [User!]!',
        '-  legacyField: String',
        ' }',
      ].join('\n');

      const context = mockContext(
        ['/test/schema.graphql'],
        { '/test/schema.graphql': finalSchema },
        {
          isPullRequestMode: true,
          getChangedFiles: async () => ['/test/schema.graphql'],
          getDiff: async () => diff,
        },
      );

      const result = await aspect.run(context);
      const breakingChange = result.issues.find((issue) =>
        issue.message.includes('was removed from the schema'),
      );
      expect(breakingChange).toBeDefined();
      expect(breakingChange?.message).toContain('legacyField');
      expect(breakingChange?.severity).toBe('high');
    });

    it('detects an input field tightened to non-null in PR mode as a breaking change', async () => {
      const finalSchema = ['input UserFilter {', '  name: String!', '}'].join('\n');
      const diff = [
        'diff --git a/schema.graphql b/schema.graphql',
        '--- a/schema.graphql',
        '+++ b/schema.graphql',
        '@@ -1,3 +1,3 @@',
        ' input UserFilter {',
        '-  name: String',
        '+  name: String!',
        ' }',
      ].join('\n');

      const context = mockContext(
        ['/test/schema.graphql'],
        { '/test/schema.graphql': finalSchema },
        {
          isPullRequestMode: true,
          getChangedFiles: async () => ['/test/schema.graphql'],
          getDiff: async () => diff,
        },
      );

      const result = await aspect.run(context);
      const breakingChange = result.issues.find((issue) =>
        issue.message.includes('changed from nullable'),
      );
      expect(breakingChange).toBeDefined();
      expect(breakingChange?.message).toContain('UserFilter.name');
    });

    it('does not flag an output field tightened to non-null (backward-compatible)', async () => {
      const finalSchema = ['type Query {', '  count: Int!', '}'].join('\n');
      const diff = [
        'diff --git a/schema.graphql b/schema.graphql',
        '--- a/schema.graphql',
        '+++ b/schema.graphql',
        '@@ -1,3 +1,3 @@',
        ' type Query {',
        '-  count: Int',
        '+  count: Int!',
        ' }',
      ].join('\n');

      const context = mockContext(
        ['/test/schema.graphql'],
        { '/test/schema.graphql': finalSchema },
        {
          isPullRequestMode: true,
          getChangedFiles: async () => ['/test/schema.graphql'],
          getDiff: async () => diff,
        },
      );

      const result = await aspect.run(context);
      const breakingChange = result.issues.find((issue) => issue.message.includes('count'));
      expect(breakingChange).toBeUndefined();
    });

    it('detects an argument tightened to non-null as a breaking change', async () => {
      const finalSchema = ['type Query {', '  search(q: String!): [String!]!', '}'].join('\n');
      const diff = [
        'diff --git a/schema.graphql b/schema.graphql',
        '--- a/schema.graphql',
        '+++ b/schema.graphql',
        '@@ -1,3 +1,3 @@',
        ' type Query {',
        '-  search(q: String): [String!]!',
        '+  search(q: String!): [String!]!',
        ' }',
      ].join('\n');

      const context = mockContext(
        ['/test/schema.graphql'],
        { '/test/schema.graphql': finalSchema },
        {
          isPullRequestMode: true,
          getChangedFiles: async () => ['/test/schema.graphql'],
          getDiff: async () => diff,
        },
      );

      const result = await aspect.run(context);
      const breakingChange = result.issues.find((issue) => issue.message.includes('argument'));
      expect(breakingChange).toBeDefined();
      expect(breakingChange?.message).toContain('Query.search(q)');
    });

    it('does not let a same-named field on another type mask a removal', async () => {
      const finalSchema = ['type Post {', '  id: ID!', '}'].join('\n');
      const diff = [
        'diff --git a/schema.graphql b/schema.graphql',
        '--- a/schema.graphql',
        '+++ b/schema.graphql',
        '@@ -1,7 +1,3 @@',
        '-type User {',
        '-  id: ID!',
        '-}',
        '-',
        ' type Post {',
        '   id: ID!',
        ' }',
      ].join('\n');

      const context = mockContext(
        ['/test/schema.graphql'],
        { '/test/schema.graphql': finalSchema },
        {
          isPullRequestMode: true,
          getChangedFiles: async () => ['/test/schema.graphql'],
          getDiff: async () => diff,
        },
      );

      const result = await aspect.run(context);
      const removedType = result.issues.find((issue) => issue.message.includes('type "User"'));
      expect(removedType).toBeDefined();
    });

    it('extracts a @Query(() => Type) decorator resolver despite the nested parens', async () => {
      const schema = ['type Query {', '  users: [User!]!', '}'].join('\n');
      const resolverTs = [
        '@Resolver()',
        'class UserResolver {',
        '  @Query(() => [User])',
        '  users() {',
        '    return [];',
        '  }',
        '}',
      ].join('\n');

      const context = mockContext(['/test/schema.graphql', '/test/src/resolver.ts'], {
        '/test/schema.graphql': schema,
        '/test/src/resolver.ts': resolverTs,
      });

      const result = await aspect.run(context);
      const missingResolver = result.issues.find((issue) =>
        issue.message.includes('no matching resolver was found'),
      );
      expect(missingResolver).toBeUndefined();
    });
  });

  it('detects breaking changes when a PR deletes the only contract file', async () => {
    const diff = [
      'diff --git a/openapi.yaml b/openapi.yaml',
      '--- a/openapi.yaml',
      '+++ /dev/null',
      '@@ -1,7 +0,0 @@',
      '-openapi: 3.0.0',
      '-info:',
      '-  title: Test API',
      '-  version: 1.0.0',
      '-paths:',
      '-  /users:',
      '-    get:',
    ].join('\n');

    const context = mockContext(
      [],
      {},
      {
        isPullRequestMode: true,
        getChangedFiles: async () => ['/test/openapi.yaml'],
        getDiff: async () => diff,
      },
    );

    const result = await aspect.run(context);
    const breakingChange = result.issues.find((issue) => issue.message.includes('removed path'));
    expect(breakingChange).toBeDefined();
  });

  it('builds the route index from the whole project in PR mode, not just changed files', async () => {
    const openApiYaml = [
      'openapi: 3.0.0',
      'info:',
      '  title: Test API',
      '  version: 1.0.0',
      'paths:',
      '  /users:',
      '    get:',
      '      responses:',
      "        '200':",
      '          description: OK',
      '  /posts:',
      '    get:',
      '      responses:',
      "        '200':",
      '          description: OK',
    ].join('\n');
    // This PR only touches routesUsers.ts. routesPosts.ts implements /posts
    // but is untouched — its route must still count toward the implementation
    // index, or /posts would wrongly look unimplemented.
    const routesUsersTs = "app.get('/users', handler);";
    const routesPostsTs = "app.get('/posts', handler);";

    const context = mockContext(
      ['/test/openapi.yaml', '/test/src/routesUsers.ts', '/test/src/routesPosts.ts'],
      {
        '/test/openapi.yaml': openApiYaml,
        '/test/src/routesUsers.ts': routesUsersTs,
        '/test/src/routesPosts.ts': routesPostsTs,
      },
      {
        isPullRequestMode: true,
        getChangedFiles: async () => ['/test/src/routesUsers.ts'],
      },
    );

    const result = await aspect.run(context);
    const missingInCode = result.issues.find((issue) =>
      issue.message.includes('no matching route was found in code'),
    );
    expect(missingInCode).toBeUndefined();
  });
});
