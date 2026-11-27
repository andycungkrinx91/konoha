/**
 * @konoha/primitives — pure, zero-dependency leaf utilities.
 *
 * Layer: primitives (ADR-0001) — this package depends on nothing.
 */

export { parseYaml, stringifyYaml } from './yaml.js';
export type { YamlObject, YamlScalar, YamlValue } from './yaml.js';

export {
  assertSafeRelativePath,
  hasPathTraversalSegment,
  isPathWithinRoot,
  isSecretFilePath,
  stripWinExtendedPrefix
} from './path_safety.js';
