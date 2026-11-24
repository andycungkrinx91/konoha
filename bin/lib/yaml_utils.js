/**
 * bin/lib/yaml_utils.js — re-export of the typed parser in `src/yaml_utils.ts`.
 *
 * This file used to carry a second copy of the parser, kept in step by hand with
 * the one in `src/`. Two implementations of a parser that must round-trip the
 * same files is a drift bug waiting to happen, so there is now one
 * implementation and this path exists only for `loadBinLib('yaml_utils')` and
 * the installer's flat `~/.konoha/yaml_utils.js` layout.
 */
'use strict';

module.exports = require('../../src/yaml_utils');