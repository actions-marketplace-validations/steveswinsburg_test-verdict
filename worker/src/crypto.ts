const textEncoder = new TextEncoder();

// SEQUENCE { OID rsaEncryption (1.2.840.113549.1.1.1), NULL }
const RSA_ALGO_IDENTIFIER = new Uint8Array([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);

/** Strip trailing occurrences of a single ASCII character in O(n) time without regex backtracking. */
export function stripTrailingChar(value: string, charCode: number): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === charCode) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

/** Strip trailing forward slashes in O(n) time without regex backtracking. */
export function stripTrailingSlashes(value: string): string {
  return stripTrailingChar(value, 47 /* '/' */);
}

/** Encode bytes or a UTF-8 string as URL-safe base64 without padding. */
export function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return stripTrailingChar(btoa(binary).replace(/\+/g, '-').replace(/\//g, '_'), 61 /* '=' */);
}

/** Decode a URL-safe base64 string into bytes. */
export function base64UrlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeDerLength(len: number): Uint8Array {
  if (len < 128) return new Uint8Array([len]);
  const bytes: number[] = [];
  let remaining = len;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return new Uint8Array([0x80 | bytes.length, ...bytes]);
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Wrap a PKCS#1 RSAPrivateKey DER payload in an RFC 5208 PKCS#8 PrivateKeyInfo envelope
 * so keys downloaded directly from GitHub App settings work with Web Crypto `importKey('pkcs8', ...)`.
 */
export function wrapPkcs1InPkcs8(pkcs1Der: Uint8Array): Uint8Array {
  const version = new Uint8Array([0x02, 0x01, 0x00]);
  const octetHeader = concatBytes(new Uint8Array([0x04]), encodeDerLength(pkcs1Der.length));
  const privateKeyOctet = concatBytes(octetHeader, pkcs1Der);
  const inner = concatBytes(version, RSA_ALGO_IDENTIFIER, privateKeyOctet);
  return concatBytes(new Uint8Array([0x30]), encodeDerLength(inner.length), inner);
}

/** Import a GitHub App private key (PKCS#1 or PKCS#8 PEM) for RS256 signing. */
export async function importAppPrivateKey(pem: string): Promise<CryptoKey> {
  const normalized = pem.replace(/\\n/g, '\n').trim();
  const isPkcs1 = normalized.includes('-----BEGIN RSA PRIVATE KEY-----');
  const isPkcs8 = normalized.includes('-----BEGIN PRIVATE KEY-----');
  if (!isPkcs1 && !isPkcs8) {
    throw new Error('Unsupported GitHub App private key PEM format (expected RSA PRIVATE KEY or PRIVATE KEY).');
  }

  const base64Body = normalized
    .replace(/-----BEGIN (?:RSA )?PRIVATE KEY-----/g, '')
    .replace(/-----END (?:RSA )?PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');

  const rawDer = decodeBase64(base64Body);
  const pkcs8Der = isPkcs1 ? wrapPkcs1InPkcs8(rawDer) : rawDer;
  const keyBuffer = new Uint8Array(pkcs8Der).buffer;

  return crypto.subtle.importKey(
    'pkcs8',
    keyBuffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

/** Sign a short-lived GitHub App JWT (max 10 minutes per GitHub API rules). */
export async function signAppJwt(
  appId: string,
  privateKey: CryptoKey,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<string> {
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iat: nowSec - 60,
      exp: nowSec + 540,
      iss: appId,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, textEncoder.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}
