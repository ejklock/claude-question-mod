import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))
// The plugin lives at the repository root; a path argument builds into another copy.
const mod = process.argv[2] ?? root

// TypeBox is MIT licensed (https://github.com/sinclairzx81/typebox); the banner keeps its notice with the bundle.
const banner = '/*! TypeBox (c) sinclairzx81, MIT License, https://github.com/sinclairzx81/typebox */'

// A hooks module imports only files of the plugin, and an imported file must stay under 1 MiB:
// the bundle holds only what core/round.ts imports.
await build({
  stdin: {
    contents: [
      "export { Type } from 'typebox'",
      "export { Check, Errors } from 'typebox/value'",
    ].join('\n'),
    resolveDir: root,
    sourcefile: 'typebox-entry.mjs',
  },
  outfile: join(mod, 'core', 'vendor', 'typebox.mjs'),
  bundle: true,
  minify: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  legalComments: 'none',
  banner: { js: banner },
})

// The types of the bundle are TypeBox's own, read from the devDependency by relative path: the type-check
// and `claude plugin validate` resolve no bare specifier from node_modules. The declaration is never loaded
// at run time, so an installed plugin needs no node_modules; validate there reads `Static<>` as `any` and
// warns, so run `npm ci` before validating for the full types.
const types = '../../node_modules/typebox/build'
await writeFile(
  join(mod, 'core', 'vendor', 'typebox.d.mts'),
  [
    `export { Type } from '${types}/index.mjs'`,
    `export type { Static } from '${types}/index.mjs'`,
    `export { Check, Errors } from '${types}/value/index.mjs'`,
    '',
  ].join('\n'),
)
