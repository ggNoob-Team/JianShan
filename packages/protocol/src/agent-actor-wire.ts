// Shared with the zero-Zod pairing offer parser.
export const MAX_CLIENT_NAME_LENGTH = 120;
export const PAIRING_ROLES = ["admin", "member"] as const;
export type PairingRole = (typeof PAIRING_ROLES)[number];
