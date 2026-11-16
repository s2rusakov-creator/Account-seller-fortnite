/**
 * Teaches Node the `@/` path alias that tsconfig defines and Next understands.
 *
 * Without this, importing any app module from a script fails the moment that
 * module reaches for `@/lib/...`. The alternative — reshaping source files so a
 * test runner can load them — puts the tail in charge of the dog.
 *
 * Used as `node --import ./scripts/alias-hook.mjs <script>`.
 */
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, statSync } from 'node:fs';

const src = join(dirname(dirname(fileURLToPath(import.meta.url))), 'src');

/** The extensions TypeScript lets a source file omit. */
const CANDIDATES = ['.ts', '.tsx', '.json', '/index.ts'];

function firstThatExists(base) {
  return [base, ...CANDIDATES.map((suffix) => base + suffix)]
    .find((path) => existsSync(path) && statSync(path).isFile());
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    // The `@/` alias, which tsconfig defines and Node does not.
    if (specifier.startsWith('@/')) {
      const resolved = firstThatExists(join(src, specifier.slice(2)));
      if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
      return nextResolve(specifier, context);
    }

    // Extensionless relative imports. Bundlers accept "./types"; Node does
    // not, and the app's own modules are written the way Next expects rather
    // than the way a test runner would prefer.
    if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier) && context.parentURL) {
      const from = dirname(fileURLToPath(context.parentURL));
      const resolved = firstThatExists(join(from, specifier));
      if (resolved) return { url: pathToFileURL(resolved).href, shortCircuit: true };
    }

    return nextResolve(specifier, context);
  },
});
