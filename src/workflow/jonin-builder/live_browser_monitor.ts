/**
 * src/workflow/jonin-builder/live_browser_monitor.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  DEFAULT_VIEWPORTS,
  auditModernFrontendUi,
  auditProjectUiDirectory,
  buildDevSpawnSpec,
  collectProjectUiSource,
  detectDevServerUrlFromOutput,
  fetchHtmlPage,
  inspectMotionAnd3dCapabilities,
  inspectRenderedHtml,
  isBrowserAutoOpenBlocked,
  normalizeLocalDevUrl,
  openSystemBrowser,
  resolveDevPackageManager,
  resolveSystemBrowserCommand,
  runLiveBrowserMonitor,
  startDevServerWithLiveBrowser,
  verifyInteractiveExperienceWithPlaywright,
  waitForDevServer
} = domain.workflowJoninLiveBrowserMonitor;
