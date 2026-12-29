import { ApiError } from '../http.js';
import { AuthFlowError } from '../microsoft.js';
import type { AppContext } from '../flows.js';

/** Convert internal errors into API errors; upstream Microsoft/Minecraft failures become 502 with a clear code. */
export function toApiError(ctx: AppContext, err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof AuthFlowError) {
    if (err.code === 'FLOW_NOT_FOUND' || err.code === 'ACCOUNT_MISSING') return new ApiError(404, err.code, err.message);
    if (err.code === 'ACCOUNT_MISMATCH') return new ApiError(409, err.code, err.message);
    ctx.logger.recordError('microsoft-auth', `${err.code} at ${err.stage}${err.httpStatus ? ` (HTTP ${err.httpStatus})` : ''}`);
    return new ApiError(502, err.code, err.message);
  }
  ctx.logger.error('http', err instanceof Error ? err.message : 'Unknown error', {
    stack: err instanceof Error ? err.stack?.split('\n').slice(0, 4).join(' | ') : undefined,
  });
  return new ApiError(500, 'INTERNAL', 'Unexpected server error.');
}
