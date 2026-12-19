'use strict';

/**
 * Public entry point for Konoha's opt-in runtime Generative UI subsystem.
 */

export {
  KUI_FORMAT_VERSION,
  KUI_COMPONENT_TYPES,
  COMPONENT_PROP_SCHEMAS,
  detectXssVector,
  validateSafeUrl,
  validateKuiFrame,
  type KuiComponentType,
  type KuiRejectionCode,
  type KuiValidationIssue,
  type KuiValidationError,
  type KuiComponentNode,
  type KuiMetaFrame,
  type KuiDoneFrame,
  type KuiFrame,
  type ValidateFrameResult
} from './schema';

export {
  KUI_ICON_NAMES,
  PHOSPHOR_ICON_SPECS,
  buildGenerativeUiThemeTokens,
  type KuiIconName,
  type PhosphorIconSpec,
  type GenerativeUiThemeTokens
} from './tokens';

export {
  KUI_STREAM_MIME,
  KuiStreamDecoder,
  decodeKuiLines,
  buildGenerativeUiSystemPrompt,
  type KuiDecodeEvent
} from './dsl';

export {
  buildKuiTree,
  escapeStyleTagContent,
  renderHtmlPreviewDocument,
  sanitizeKuiUrl,
  sanitizeKuiNodeUrls,
  type KuiTreeItem
} from './renderer_html';

export {
  GENERATIVE_UI_TARGETS,
  normalizeGenerativeUiTarget,
  renderGenerativeUi,
  renderGenerativeUiForAllTargets,
  type GenerativeUiTarget,
  type RenderGenerativeUiOptions,
  type RenderedGenerativeUi
} from './renderer';

export {
  iterateGenerativeUiChunks,
  consumeGenerativeUiChunks,
  streamGenerativeUi,
  type GenerativeUiStreamEvent,
  type StreamGenerativeUiOptions,
  type StreamGenerativeUiResult
} from './router_stream';
