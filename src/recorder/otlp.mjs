/** How long one send of spans may take before it is given up, to be tried again at the next pass. */
const SEND_MS = 10_000;

/**
 * Where the recorder sends its spans, from the environment: the URL `BOARD_OTLP_ENDPOINT` names, the
 * one an OTLP/HTTP receiver takes traces at (such as `http://localhost:6006/v1/traces`), with
 * `PHOENIX_API_KEY` as its key where set. No endpoint means no spans are sent, and nothing reaches
 * the network.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {{ endpoint: string, apiKey?: string } | undefined}
 */
export function otlpTarget(env) {
  if (!env.BOARD_OTLP_ENDPOINT) return undefined;
  return { endpoint: env.BOARD_OTLP_ENDPOINT, ...(env.PHOENIX_API_KEY ? { apiKey: env.PHOENIX_API_KEY } : {}) };
}

/**
 * @param {{ endpoint: string, apiKey?: string }} target
 * @returns {(body: object) => Promise<void>} posts one OTLP/HTTP JSON request of spans to the
 *   endpoint, with the key as a bearer token where there is one, and resolves once the receiver has
 *   taken it; rejects, saying why, where the receiver answers other than 2xx or cannot be reached
 */
export function otlpSender({ endpoint, apiKey }) {
  const headers = { 'content-type': 'application/json', ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }) };
  return async (body) => {
    let response;
    try {
      response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(SEND_MS) });
    } catch (error) {
      throw new Error(`the trace receiver at ${endpoint} cannot be reached: ${error.cause?.message ?? error.message}`);
    }
    await response.body?.cancel();
    if (!response.ok) throw new Error(`the trace receiver at ${endpoint} answered ${response.status} ${response.statusText}`);
  };
}
