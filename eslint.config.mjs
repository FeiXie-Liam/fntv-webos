import js from '@eslint/js';
import globals from 'globals';
import { readFileSync, readdirSync } from 'node:fs';
import { Linter } from 'eslint';

// 经典浏览器脚本共用顶层作用域，运行时加载顺序由 index.html 保持。
const shared = {},
  declared = new Map();
for (const name of readdirSync('apps/tv').filter((n) => n.endsWith('.js'))) {
  const text = readFileSync(`apps/tv/${name}`, 'utf8');
  const parser = new Linter();
  parser.verify(text, { languageOptions: { ecmaVersion: 2022, sourceType: 'script' } });
  const names = parser
    .getSourceCode()
    .ast.body.flatMap((node) =>
      node.type === 'VariableDeclaration'
        ? node.declarations.map((d) => d.id.name)
        : node.id?.name
          ? [node.id.name]
          : [],
    );
  declared.set(name, new Set(names));
  for (const name of names) shared[name] = 'writable';
}
export default [
  {
    ignores: [
      'work/**',
      'outputs/**',
      'build/**',
      'dist/**',
      'node_modules/**',
      'third_party/**',
      'packages/**',
      'artifacts/**',
    ],
  },
  js.configs.recommended,
  ...[...declared].map(([file, names]) => ({
    files: [`apps/tv/${file}`],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: {
        ...Object.fromEntries(
          Object.entries({ ...globals.browser, ...globals.worker }).filter(
            ([name]) => !names.has(name),
          ),
        ),
        ...Object.fromEntries(Object.entries(shared).filter(([name]) => !names.has(name))),
        CryptoJS: 'readonly',
        webOS: 'readonly',
        Mediabunny: 'readonly',
        SoundTouchLibrary: 'readonly',
        FntvAudioDecoder: 'readonly',
      },
    },
    rules: {
      'preserve-caught-error': 'off',
      'no-unused-vars': ['error', { vars: 'local', args: 'none', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  })),
  {
    files: ['services/**/*.js'],
    languageOptions: { ecmaVersion: 2020, sourceType: 'commonjs', globals: globals.node },
    rules: { 'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }] },
  },
  {
    files: ['scripts/**/*.mjs', 'test/**/*.mjs', 'eslint.config.mjs'],
    languageOptions: { globals: globals.node },
  },
];
