---
type: ADR
title: A harness-neutral TypeScript core with the TypeBox schema as its one source serves every harness adapter
description: One TypeScript core holds the round's TypeBox schema, validation and answer shape; Claude Code and pi adapters import it.
owner: Evaldo Klock
status: Accepted
timestamp: 2026-12-07T02:54:39Z
---

# 0002. A harness-neutral TypeScript core with the TypeBox schema as its one source serves every harness adapter

## Context

The question tool is wanted in Claude Code first and in pi second, and the owner rejected one repository per harness with its own schema (se-configs issue 0261, Decision, 2026-12-07). Each harness reads a tool's parameters differently: Claude Code takes a JSON Schema in `$.tool.register({ inputSchema })`; pi takes a TypeBox schema in `pi.registerTool({ parameters })` and maps `typebox` imports to its own copy (the pi 1.6.0 extensions guide). The schema the model reads, the TypeScript types and the validation drift apart when written three times.

## Decision

We will keep a harness-neutral TypeScript core in `core/` (the round's schema, its validation, the answer shape and the checks a schema cannot express: unique ids, `recommended` naming an option) that every adapter imports, with the Claude Code adapter in `hooks/` and the pi adapter in `pi/`. The round's schema is written once with TypeBox: `Type.Object(...)` is the JSON Schema the model reads, `Static<>` gives the types and `Value.Errors` validates. A hooks module imports only files of the plugin and an installed plugin runs without `npm install`, so the Claude Code mod carries TypeBox as `claude-mermaid-render` carries `mermaid.js`: `typebox` is a pinned devDependency, a build script bundles only what the core imports into one committed `core/vendor/typebox.mjs` with esbuild, and CI fails when that bundle differs from a fresh build (owner, 2026-12-07). Copying the whole published build (1,102 files, 4.7 MB) was tried in issue 0001 and dropped.

If the Claude Code mod cannot load the bundled TypeBox, the schema becomes a plain JSON Schema `const` with types from `json-schema-to-ts` (`FromSchema`, types only) and a small validator of our own, which pi wraps with `Type.Unsafe`; this ADR is then edited in place.

Rejected: Claude Code only, and one repository per harness (owner, se-configs 0261); a Rust core compiled to WebAssembly, loaded by `$.wasm.compile` and pi's `WebAssembly`, at the cost of a cargo and wasm-bindgen build and a versioned artifact (owner, se-configs 0261); Ajv compiled standalone at build time, which adds a build step and generated code in the repository.

## Consequences

**Easier / gained:**
- One schema: the model, the types and the validation cannot disagree.
- pi gets the schema natively; its adapter is UI and wiring only.

**Harder / accepted trade-offs:**
- A build step (esbuild) and a committed bundle to rebuild when the pinned TypeBox version changes.
- The core may import nothing harness-specific: no `claude-code` and no pi types.

**Follow-ups:**
- Issue 0007: the pi adapter.

## Verification

**Implementation impact:** `core/`, `core/vendor/`, `hooks/`, later `pi/`.

**Verification criteria:**
- No file under `core/` imports `claude-code` or a pi package (a grep in the test suite or the gate).
- The tool's registered `inputSchema` is the core's TypeBox schema object, asserted by a test.
