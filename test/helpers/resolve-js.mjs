// Node hooks so the UI's modules (written for Next.js's bundler) load in plain Node for tests:
//   resolve: they import './core' without the .js extension that Node's ESM loader requires
//   load:    ES modules under ui/ may contain JSX; TypeScript (a dev dependency) turns it into plain calls
// UMD files such as ui/models/urgency.js have no import/export and are left to Node as CommonJS.
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

export async function resolve(specifier, context, nextResolve) {
  try { return await nextResolve(specifier, context); } catch (error) {
    if (!/^\.\.?\//.test(specifier) || /\.\w+$/.test(specifier)) throw error;
    return nextResolve(`${specifier}.js`, context);
  }
}

export async function load(url, context, nextLoad) {
  if (!url.startsWith('file:') || !/\/ui\/.*\.js$/.test(url)) return nextLoad(url, context);
  const source = await readFile(new URL(url), 'utf8');
  if (!/^\s*(import|export)\s/m.test(source)) return nextLoad(url, context);
  const { outputText } = ts.transpileModule(source, {
    fileName: url, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, allowJs: true },
  });
  return { format: 'module', source: outputText, shortCircuit: true };
}
