/**
 * bin/lib/yaml_utils.ts — re-export of the typed parser in `src/yaml_utils.ts`.
 *
 * Exists for `loadBinLib('yaml_utils')` and callers resolving `bin/lib/yaml_utils`;
 * the single canonical implementation lives in `src/yaml_utils.ts`.
 */

export type YamlScalar = string | number | boolean | null;
export type YamlValue = YamlScalar | YamlObject | YamlValue[];
export interface YamlObject {
  [key: string]: YamlValue;
}

interface YamlUtilsModule {
  parseYaml: (yamlStr: string | null | undefined) => YamlValue;
  stringifyYaml: (val: unknown, indent?: number) => string;
}

const yamlUtils = require('../../src/yaml_utils') as YamlUtilsModule;

export const parseYaml = yamlUtils.parseYaml;
export const stringifyYaml = yamlUtils.stringifyYaml;
