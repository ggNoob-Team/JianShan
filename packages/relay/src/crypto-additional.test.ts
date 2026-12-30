import nacl from "tweetnacl";
import { describe, expect, it } from "vitest";
import {
  decrypt,
  deriveSharedKey,
  encrypt,
  exportPublicKey,
  exportSecretKey,
  generateKeyPair,
  importPublicKey,
  importSecretKey,
} from "./crypto.js";

const SECRET_KEY_A = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const SECRET_KEY_B = Uint8Array.from({ length: 32 }, (_, index) => 0xa0 + index);

function fixedKeyPair(secretKey: Uint8Array) {
  return nacl.box.keyPair.fromSecretKey(secretKey);
}

function decryptedBytes(sharedKey: Uint8Array, ciphertext: ArrayBuffer): number[] {
  return Array.from(new Uint8Array(decrypt(sharedKey, ciphertext)));
}

describe("crypto additional interoperability", () => {
  it("roundtrips a deterministic secret key through the e2ee serialization helpers", () => {
    const keyPair = fixedKeyPair(SECRET_KEY_A);
    const encoded = exportSecretKey(keyPair.secretKey);

    expect(importSecretKey(encoded)).toEqual(SECRET_KEY_A);
  });

  it("uses exported public and secret keys to interoperate after re-import", () => {
    const daemon = fixedKeyPair(SECRET_KEY_A);
    const client = fixedKeyPair(SECRET_KEY_B);

    const daemonSecret = importSecretKey(exportSecretKey(daemon.secretKey));
    const clientPublic = importPublicKey(exportPublicKey(client.publicKey));
    const daemonPublic = importPublicKey(exportPublicKey(daemon.publicKey));
    const clientSecret = importSecretKey(exportSecretKey(client.secretKey));

    const daemonSharedKey = deriveSharedKey(daemonSecret, clientPublic);
    const clientSharedKey = deriveSharedKey(clientSecret, daemonPublic);
    const ciphertext = encrypt(daemonSharedKey, "fixed fixture message");

    expect(decryptedBytes(clientSharedKey, ciphertext)).toEqual(
      Array.from(new TextEncoder().encode("fixed fixture message")),
    );
  });

  it("roundtrips deterministic binary data and an empty message", () => {
    const daemon = fixedKeyPair(SECRET_KEY_A);
    const client = fixedKeyPair(SECRET_KEY_B);
    const sharedKey = deriveSharedKey(daemon.secretKey, client.publicKey);
    const binary = Uint8Array.from([0, 1, 2, 127, 128, 254, 255]).buffer;

    expect(decryptedBytes(sharedKey, encrypt(sharedKey, binary))).toEqual([
      0, 1, 2, 127, 128, 254, 255,
    ]);
    expect(decryptedBytes(sharedKey, encrypt(sharedKey, ""))).toEqual([]);
  });

  it("rejects ciphertext that is too short or cannot be opened", () => {
    const daemon = fixedKeyPair(SECRET_KEY_A);
    const client = fixedKeyPair(SECRET_KEY_B);
    const sharedKey = deriveSharedKey(daemon.secretKey, client.publicKey);
    const other = fixedKeyPair(Uint8Array.from({ length: 32 }, (_, index) => 0x40 + index));
    const otherSharedKey = deriveSharedKey(other.secretKey, daemon.publicKey);
    const ciphertext = encrypt(sharedKey, "fixture");

    expect(() => decrypt(sharedKey, new ArrayBuffer(23))).toThrowError(
      "Ciphertext bundle too short",
    );
    expect(() => decrypt(otherSharedKey, ciphertext)).toThrowError("Decryption failed");
  });

  it("returns independently generated key pairs with the expected key sizes", () => {
    const keyPair = generateKeyPair();

    expect(keyPair.publicKey.byteLength).toBe(32);
    expect(keyPair.secretKey.byteLength).toBe(32);
  });
});
