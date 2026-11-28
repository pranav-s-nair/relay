/** @type {import('next').NextConfig} */
export default {
  // PGlite ships a WASM binary; bundling it breaks the loader.
  serverExternalPackages: ['@electric-sql/pglite'],

  /**
   * The repo uses ESM-style relative imports with a `.js` extension, which is what Node and tsx
   * want. The bundler has to be told that `./schema.js` means `./schema.ts`.
   */
  webpack: (config) => {
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js'],
      '.mjs': ['.mts', '.mjs'],
    };
    return config;
  },
  turbopack: {
    resolveExtensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json'],
  },
};
