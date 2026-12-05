/**
 * packages/adapters/src/http/index.ts — ADR-0001 HTTP adapter subsystem barrel and facade.
 */

import * as webServer from './web_server.js';
export * as web from './web/index.js';
export { webServer };

export type WebServerContext = webServer.WebServerContext;
export type WebServerInstance = webServer.WebServerInstance;
export type StartResult = webServer.StartResult;
export type CreateWebServerOptions = webServer.CreateWebServerOptions;

export const createWebServer = webServer.createWebServer;
export const startWebServer = webServer.startWebServer;
export const getDistDir = webServer.getDistDir;
export const handleWebServerRequest = webServer.handleWebServerRequest;
export const generateSessionToken: () => string = webServer.generateSessionToken;
export const persistSessionToken: (token: string) => void = webServer.persistSessionToken;
