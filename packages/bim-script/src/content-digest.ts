// SPDX-License-Identifier: Apache-2.0
import { sha384, sha512 } from "@noble/hashes/sha2.js";
import { ARCHIVAL_CONTENT_DIGEST_ALGORITHM, sha256, toHex, type ContentDigest, type ContentDigestAlgorithm } from "@permitzip/bim-kernel";

// Script reviews return before the next edit. The kernel's Web Crypto helper is asynchronous.
// Keep the same wire format and default in browsers, workers and the isolated script runner.
const hashes = { sha256, sha384, sha512 } as const;

export function contentDigestOfSync(bytes: Uint8Array, algorithm: ContentDigestAlgorithm = ARCHIVAL_CONTENT_DIGEST_ALGORITHM): ContentDigest {
  return `${algorithm}:${toHex(hashes[algorithm](bytes))}`;
}
