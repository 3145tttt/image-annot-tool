import tseslint from 'typescript-eslint';

export default [
  { ignores: ['dist/**', 'public/opencv.js'] },
  ...tseslint.configs.recommended,
  {
    files: ['src/core/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: ['react', 'react/*', 'react-dom', 'react-dom/*', 'zustand', 'zustand/*'] },
      ],
    },
  },
];
