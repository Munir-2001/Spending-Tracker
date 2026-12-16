/**
 * Decision for the shared daily AI quota (assistant, voice transcription, voice
 * parsing), given the result of the `consume_assistant_quota` RPC. Fails CLOSED:
 * only a missing function (migration 0026 not applied) is allowed through, so a
 * transient database error can't turn into unlimited model/transcription spend.
 */
type RpcError = { code?: string; message?: string } | null;

const FUNCTION_MISSING = new Set(["PGRST202", "42883"]);

export function quotaAllows(data: unknown, error: RpcError): boolean {
  if (!error) return data === true;
  return Boolean(error.code && FUNCTION_MISSING.has(error.code));
}
