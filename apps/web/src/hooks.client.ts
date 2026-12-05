// SvelteKit client hook for handling unexpected client-side exceptions.
export function handleError({
  error,
  status,
  message
}: {
  error: unknown;
  status?: number;
  message?: string;
}) {
  const errObj = error as { message?: string; status?: number } | null | undefined;
  const error_id = 'err_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const safeMsg = errObj?.message || message || 'An unexpected client error occurred.';
  const resolvedStatus = status || errObj?.status || (safeMsg.toLowerCase().includes('not found') ? 404 : 500);
  console.error(`[SvelteKit Client Error ${error_id}] status=${resolvedStatus}:`, safeMsg);

  return {
    message: safeMsg,
    error_id,
    status: resolvedStatus
  };
}
