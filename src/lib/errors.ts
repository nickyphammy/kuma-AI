/**
 * One error shape for the whole app.
 *
 * Every route handler funnels thrown values through `errorResponse`, which
 * narrows on `KumaError` to recover a real HTTP status. Anything that does not
 * extend `KumaError` becomes a 500, so subclass rather than throwing bare
 * `Error` when the status matters to the UI.
 */
export class KumaError extends Error {
  status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = "KumaError";
    this.status = status;
  }
}

/**
 * The vault is misconfigured, unreachable, or refused a path.
 *
 * Defaults to 400 because these are almost always "you have not set
 * `KUMA_VAULT_PATH`" or "that path is not a directory" — a configuration
 * problem the user can act on, not a server fault.
 */
export class VaultError extends KumaError {
  constructor(message: string, status = 400) {
    super(message, status);
    this.name = "VaultError";
  }
}

/**
 * Retrieval or indexing failed.
 *
 * Defaults to 409 because the common case is "an index run is already in
 * flight" — the request is well-formed but conflicts with current state.
 */
export class RagError extends KumaError {
  constructor(message: string, status = 409) {
    super(message, status);
    this.name = "RagError";
  }
}
