/**
 * Minimal mock for the `vscode` module so test files can require production modules that
 * `require('vscode')` at the top level. Only the stubs utils.js and server.js touch.
 */

class ThemeColor {
  id: string;
  constructor(id: string) {
    this.id = id;
  }
}

export { ThemeColor };

export const StatusBarAlignment = { Left: 1, Right: 2 };

export const window = {
  createOutputChannel: () => ({
    appendLine: () => {},
    show: () => {},
    dispose: () => {},
  }),
  createStatusBarItem: () => ({
    text: '',
    tooltip: '',
    command: '',
    backgroundColor: undefined as unknown,
    show: () => {},
    hide: () => {},
    dispose: () => {},
  }),
};

export const workspace = {
  getConfiguration: () => ({
    get: (_key: string, defaultValue: unknown) => defaultValue,
  }),
  workspaceFolders: null as unknown,
};

export const commands = {
  registerCommand: () => ({ dispose: () => {} }),
  executeCommand: async () => {},
  getCommands: async () => [] as string[],
};

export const extensions = {
  getExtension: () => null as unknown,
};
