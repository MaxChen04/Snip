// Runtime secrets and local-only vars, declared here so `npm run cf-typegen` cannot drop them (it only sees what is
// in .dev.vars). Merges with the generated `Env` interface; duplicate members must keep the exact same type.

interface Env {
  /** HMAC key for the owner link. Separate from SESSION_SECRET so rotating one keeps the other. */
  OWNER_LINK_SECRET: string
  /**
   * Bearer for /transfer/*, set only during a move or pull. Typed as a string because every
   * route that reads it has already refused the request when it is unset.
   */
  TRANSFER_TOKEN: string
  SESSION_SECRET: string
  CAPTURE_TOKEN: string
  /** Optional: GitHub sign-in mounts whenever a client id exists and explains a missing secret. */
  GITHUB_CLIENT_ID: string
  GITHUB_CLIENT_SECRET: string
  /** Local .dev.vars only; never deployed. */
  DEV_LOGIN: string
  /** The desktop app's local model service, minted per launch (desktop/models.cjs). Absent in the cloud. */
  SNIP_MODELS_URL?: string
  SNIP_MODELS_TOKEN?: string
}
