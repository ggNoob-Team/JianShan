import { describe, expect, it } from "vitest";
import { arrayBufferToBase64, base64ToArrayBuffer } from "./base64.js";

function bytes(...values: number[]): ArrayBuffer {
  const buffer = new ArrayBuffer(values.length);
  new Uint8Array(buffer).set(values);
  return buffer;
}

describe("base64 helpers", () => {
  it("encodes an ArrayBuffer using standard base64 and decodes it back", () => {
    const input = bytes(0, 1, 2, 253, 254, 255);

    expect(arrayBufferToBase64(input)).toBe("AAEC/f7/");
    expect(Array.from(new Uint8Array(base64ToArrayBuffer("AAEC/f7/")))).toEqual([
      0, 1, 2, 253, 254, 255,
    ]);
  });

  it("accepts trimmed, unpadded URL-safe base64", () => {
    const encoded = "  -_8  ";

    expect(Array.from(new Uint8Array(base64ToArrayBuffer(encoded)))).toEqual([251, 255]);
  });

  it("roundtrips an empty ArrayBuffer", () => {
    const input = new ArrayBuffer(0);

    expect(arrayBufferToBase64(input)).toBe("");
    expect(base64ToArrayBuffer("")).toEqual(input);
  });
});
