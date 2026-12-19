// Module resolution for the extracted Codex sources: extensionless relative imports and the
// "src/..." base-URL imports resolve to .ts files under vendor/codex, and "shell-quote"
// resolves to the copy inside the installed @openai/codex package. No source is rewritten.
import { register } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const vendor = pathToFileURL(path.join(import.meta.dirname, 'vendor/codex/')).href;
const codexPkg = process.env.CODEX_PKG || '/usr/local/lib/node_modules/@openai/codex';
const shellQuote = pathToFileURL(path.join(codexPkg, 'node_modules/shell-quote/index.js')).href;

const hooks = `
const vendor = ${JSON.stringify(vendor)};
const shellQuote = ${JSON.stringify(shellQuote)};
export async function resolve(specifier, context, next) {
  if (specifier === 'shell-quote') return next(shellQuote, context);
  if (specifier.startsWith('src/')) return next(new URL(specifier + '.ts', vendor).href, context);
  const fromVendor = context.parentURL && context.parentURL.startsWith(vendor);
  if (fromVendor && (specifier.startsWith('./') || specifier.startsWith('../')) && !/\\.[cm]?[jt]s$/.test(specifier)) {
    return next(new URL(specifier + '.ts', context.parentURL).href, context);
  }
  return next(specifier, context);
}`;
register('data:text/javascript,' + encodeURIComponent(hooks));
