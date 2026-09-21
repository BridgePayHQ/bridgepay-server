// Nest's CommonJS Webpack build rewrites ordinary dynamic imports to require().
// Construct the import at runtime so ESM-only dependencies still load through
// Node's native import() implementation.
// eslint-disable-next-line @typescript-eslint/no-implied-eval -- preserves native import() through the CommonJS bundle
const nativeImport = new Function(
  'specifier',
  'return import(specifier);',
) as <T>(specifier: string) => Promise<T>;

export function importEsmModule<T>(specifier: string): Promise<T> {
  return nativeImport<T>(specifier);
}
