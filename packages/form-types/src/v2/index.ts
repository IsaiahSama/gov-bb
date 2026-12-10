/*
 * The v2 form definition contract (epic #5). It sits beside v1 until cutover
 * (#34) and changes nothing in v1.
 *
 * - One file per concern in this folder (ids.ts, then expressions, logic and
 *   so on), each with its own spec. This file only re-exports them.
 * - The package root exports this module as one namespace, so no v2 name can
 *   collide with a v1 export: `import { v2 } from "@govtech-bb/form-types"`,
 *   then `v2.idSchema`, or `v2.FormIds` for a type. It resolves the same way in
 *   the CommonJS builds (apps/api) and the bundlers (apps/forms, editor_v2),
 *   with no subpath export or new tsconfig paths.
 * - Names inside carry no v2 prefix: `v2.keySchema`, not `v2.v2KeySchema`.
 * - Every field that names another element uses `idSchema`, never a bare
 *   `z.string()`. The guard in ids.spec.ts against step-qualified paths only
 *   holds while that is true.
 */
export * from "./ids";
export * from "./expressions";
export * from "./rich-text";
export * from "./logic";
export * from "./validation";
export * from "./questions";
export * from "./pages";
export * from "./processors";
export * from "./form";
export * from "./validate-definition";
