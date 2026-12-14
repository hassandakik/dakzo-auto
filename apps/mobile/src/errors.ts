export class MobileApiError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status = 0) { super(code); this.name = 'MobileApiError'; this.code = code; this.status = status; }
}

export const isCancelled = (error: unknown): boolean => error instanceof MobileApiError && error.code === 'request_cancelled';
export const isUncertainFailure = (error: unknown): boolean => !isCancelled(error) && (!(error instanceof MobileApiError) || error.code === 'invalid_response' || error.status === 0 || error.status >= 500);
export const isAccessFailure = (error: unknown): boolean => error instanceof MobileApiError && [401, 403, 404].includes(error.status);
export const failureCode = (error: unknown): string => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && /^[a-z0-9_]{1,100}$/.test(error.code) ? error.code : 'storage_unavailable';
