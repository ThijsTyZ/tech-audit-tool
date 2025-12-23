export const architectureBoundariesRules = {
  'boundaries/element-types': [
    'warn',
    {
      default: 'allow',
      // eslint-disable-next-line no-template-curly-in-string
      message: '${file.type} is not allowed to import ${dependency.type}',
      rules: [
        {
          from: 'utils',
          disallow: ['components', 'pages', 'store'],
        },
        {
          from: 'api',
          disallow: ['components', 'pages', 'store', 'services'],
        },
        {
          from: 'hooks',
          disallow: ['pages'],
        },
        {
          from: 'services',
          disallow: ['components', 'pages'],
        },
        {
          from: 'types',
          disallow: ['components', 'pages', 'store', 'services', 'api', 'utils', 'hooks'],
        },
        {
          from: 'constants',
          disallow: ['components', 'pages', 'store', 'services', 'api', 'utils', 'hooks', 'types'],
        },
      ],
    },
  ],
  'boundaries/no-private': 'warn',
  'boundaries/entry-point': 'off', // Too restrictive for a general audit without specific config
};
