// Vite config with File polyfill for Node versions lacking global File (e.g., Node 16)

const globalAny = globalThis as any;
if (!globalAny.File) {
  class SimpleFile extends Blob {
    name: string;
    lastModified: number;
    constructor(bits: any[], name: string, options: any = {}) {
      super(bits, options);
      this.name = name;
      this.lastModified = options.lastModified ?? Date.now();
    }
  }
  globalAny.File = SimpleFile;
}

export default (async () => {
  const { defineConfig } = await import('vite');
  const { crx } = await import('@crxjs/vite-plugin');
  const manifest = (await import('./manifest.json')).default;

  return defineConfig({
    plugins: [crx({ manifest })]
  });
})();
