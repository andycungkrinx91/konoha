/**
 * src/workflow/jonin-builder/live_browser_monitor.ts — thin re-export delegating to `@konoha/domain`.
 */

import type * as DomainApi from '@konoha/domain';
import { loadWorkspacePackage } from '../../workspace_pkg';

const domain = loadWorkspacePackage<typeof DomainApi>('@konoha/domain', 'domain');

export const {
  DEFAULT_VIEWPORTS,
  fetchHtmlPage,
  inspectMotionAnd3dCapabilities,
  inspectRenderedHtml,
  openSystemBrowser,
  resolveSystemBrowserCommand,
  runLiveBrowserMonitor,
  verifyInteractiveExperienceWithPlaywright,
  waitForDevServer
} = domain.workflowJoninLiveBrowserMonitor;
