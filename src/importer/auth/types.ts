/** What the login packet needs from an account, and where it comes from. */
export interface Identity {
  /** JWT chain, already the raw strings that go into the login packet's `chain` array. */
  chain: string[];
  /** Skin JWT (the `clientData` field of the login packet). */
  clientData: string;
  displayName: string;
  uuid: string;
  xuid: string;
}

export interface AuthProvider {
  readonly kind: string;
  /** Resolves a usable identity. Called once per connection; the caller caches nothing. */
  login(): Promise<Identity>;
  /** Facts this provider still needs, empty when it is self-contained. Shown by `--explain-auth`. */
  readonly missing?: string[];
}

export interface SessionFile {
  /** Raw chain JWT strings. */
  chain: string[];
  /** Skin JWT; optional when a signing key is supplied (`--key`). */
  clientData?: string;
  displayName: string;
  uuid: string;
  xuid?: string;
  /** When the session was captured, for the expiry warning. */
  capturedAt?: string;
  /** Rental server this session was captured against, if any. */
  server?: string;
}

export class AuthError extends Error {
  readonly missing: string[];

  constructor(message: string, missing: string[] = []) {
    super(message);
    this.missing = missing;
  }
}
