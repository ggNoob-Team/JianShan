import { WSOutboundMessageSchema, type WSOutboundMessage } from "../messages.js";
import { safeParseSkippingUnknownVariants, type WireReadResult } from "./unknown-variants.js";

/**
 * Browser builds use the authored schema directly. The generated AOT validator
 * is much faster per message on Hermes, but its 10 MB source costs several
 * seconds to parse on ArkWeb before the app can paint.
 */
export function validateWSOutboundMessage(input: unknown): WireReadResult<WSOutboundMessage> {
  return safeParseSkippingUnknownVariants(WSOutboundMessageSchema, input);
}
