/// <reference types="@sveltejs/kit" />

declare global {
  namespace App {
    interface Error {
      message: string;
      error_id?: string;
      status?: number;
    }
  }

  interface Window {
    toast?: unknown;
    confirmModal?: unknown;
    formDialogModal?: unknown;
    backgroundScene?: unknown;
    __themeState?: unknown;
  }
}

export {};
