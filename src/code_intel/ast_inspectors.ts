/**
 * src/code_intel/ast_inspectors.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../workspace_pkg';

export type { SyntaxNodeLike, SyntaxTreeLike, AstRef, AstParseResult } from '@konoha/domain';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  walkAst,
  parseMarkdownStructured,
  parseConfigStructured
} = domain.codeIntelAstInspectors;
