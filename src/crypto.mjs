import crypto from 'node:crypto';
import { SlipdexError } from './contracts.mjs';

export const SEALED_ALGORITHM = 'x25519-hkdf-chacha20poly1305';

const AEAD_ALGORITHM = 'chacha20-poly1305';
const AEAD_VERSION = 0x01;
const AEAD_NONCE_LEN = 12;
const AEAD_TAG_LEN = 16;
const AEAD_KEY_LEN = 32;
const AEAD_MIN_LEN = 1 + AEAD_NONCE_LEN + AEAD_TAG_LEN;

const SEALED_VERSION = 0x01;
const X25519_RAW_LEN = 32;
const HKDF_SALT_LEN = 16;
const SEALED_MIN_LEN = 1 + X25519_RAW_LEN + HKDF_SALT_LEN + AEAD_MIN_LEN;

const SCRYPT_DEFAULT_N = 16384;
const SCRYPT_DEFAULT_R = 8;
const SCRYPT_DEFAULT_P = 1;
const SCRYPT_DEFAULT_KEYLEN = 32;
const SCRYPT_MIN_SALT_LEN = 16;

// RFC 8410 ASN.1 SPKI header for 32-byte raw X25519 public keys
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

function toBuffer(input, label) {
  if (Buffer.isBuffer(input)) return input;
  if (ArrayBuffer.isView(input)) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return Buffer.from(input);
  }
  if (typeof input === 'string') {
    return Buffer.from(input, 'utf8');
  }
  throw new SlipdexError('INVALID_CRYPTO_INPUT', `Expected Buffer, Uint8Array, or string for ${label}`, {
    status: 422,
    exitCode: 2,
  });
}

function toBytesView(input, label) {
  if (Buffer.isBuffer(input)) return input;
  if (ArrayBuffer.isView(input)) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return Buffer.from(input);
  }
  throw new SlipdexError('INVALID_CRYPTO_INPUT', `Expected binary Buffer or Uint8Array for ${label}`, {
    status: 422,
    exitCode: 2,
  });
}

function assertKeyLength(keyBuf) {
  const key = toBytesView(keyBuf, 'key');
  if (key.byteLength !== AEAD_KEY_LEN) {
    throw new SlipdexError('INVALID_KEY_LENGTH', `Expected ${AEAD_KEY_LEN}-byte key, received ${key.byteLength}`, {
      status: 422,
      exitCode: 2,
    });
  }
  return key;
}

function assertKeyId(keyId) {
  if (typeof keyId !== 'string' || !keyId.trim() || keyId.length > 128) {
    throw new SlipdexError('INVALID_KEY_ID', 'Key identifier must be a non-empty string (<= 128 chars)', {
      status: 422,
      exitCode: 2,
    });
  }
  return keyId;
}

function privkeyWrapAad(keyId) {
  return Buffer.from(`slipdex-sealed-privkey-v1:${assertKeyId(keyId)}`, 'utf8');
}

function sealedInfo(keyId) {
  return Buffer.from(`slipdex-sealed-v1:${assertKeyId(keyId)}`, 'utf8');
}

function extractRawX25519PublicKey(publicKeyObj) {
  const spki = publicKeyObj.export({ type: 'spki', format: 'der' });
  if (
    spki.length !== X25519_SPKI_PREFIX.length + X25519_RAW_LEN ||
    !crypto.timingSafeEqual(spki.subarray(0, X25519_SPKI_PREFIX.length), X25519_SPKI_PREFIX)
  ) {
    throw new SlipdexError('INVALID_PUBLIC_KEY', 'Unexpected X25519 SPKI encoding', { status: 500 });
  }
  return Buffer.from(spki.subarray(X25519_SPKI_PREFIX.length));
}

function importRawX25519PublicKey(publicKeyRawBuf) {
  const raw = toBytesView(publicKeyRawBuf, 'publicKeyRaw');
  if (raw.byteLength !== X25519_RAW_LEN) {
    throw new SlipdexError('INVALID_PUBLIC_KEY', `Expected ${X25519_RAW_LEN}-byte X25519 public key`, {
      status: 422,
      exitCode: 2,
    });
  }
  const spki = Buffer.concat([X25519_SPKI_PREFIX, raw]);
  return crypto.createPublicKey({ key: spki, format: 'der', type: 'spki' });
}

/**
 * Overwrite sensitive byte buffers in place.
 * @param {Buffer | ArrayBufferView | ArrayBuffer | null | undefined} buf
 */
export function zeroBuffer(buf) {
  if (!buf) return;
  if (Buffer.isBuffer(buf)) {
    buf.fill(0);
    return;
  }
  if (ArrayBuffer.isView(buf)) {
    new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).fill(0);
    return;
  }
  if (buf instanceof ArrayBuffer) {
    new Uint8Array(buf).fill(0);
  }
}

/**
 * Derive a 32-byte key from a passphrase using scrypt with a CSPRNG salt.
 * @param {string | Buffer | Uint8Array} passphrase
 * @param {Buffer | Uint8Array | null} [saltBuf]
 * @param {{ N?: number, r?: number, p?: number, keylen?: number, saltHex?: string }} [params]
 * @returns {{ key: Buffer, salt: Buffer, params: { kdf: 'scrypt', N: number, r: number, p: number, keylen: number, saltHex: string } }}
 */
export function derivePassphraseKey(passphrase, saltBuf = null, params = {}) {
  let passBuf;
  if (typeof passphrase === 'string') {
    if (passphrase.length === 0) {
      throw new SlipdexError('INVALID_PASSPHRASE', 'Passphrase must be non-empty', {
        status: 422,
        exitCode: 2,
      });
    }
    passBuf = Buffer.from(passphrase, 'utf8');
  } else {
    const view = toBytesView(passphrase, 'passphrase');
    if (view.byteLength === 0) {
      throw new SlipdexError('INVALID_PASSPHRASE', 'Passphrase must be non-empty', {
        status: 422,
        exitCode: 2,
      });
    }
    passBuf = Buffer.from(view);
  }

  const N = Number.isInteger(params?.N) ? params.N : SCRYPT_DEFAULT_N;
  const r = Number.isInteger(params?.r) ? params.r : SCRYPT_DEFAULT_R;
  const p = Number.isInteger(params?.p) ? params.p : SCRYPT_DEFAULT_P;
  const keylen = Number.isInteger(params?.keylen) ? params.keylen : SCRYPT_DEFAULT_KEYLEN;

  if (N < SCRYPT_DEFAULT_N || (N & (N - 1)) !== 0 || N > 1048576) {
    zeroBuffer(passBuf);
    throw new SlipdexError('INVALID_KDF_PARAMS', 'scrypt N must be a power of 2 in [16384, 1048576]', {
      status: 422,
      exitCode: 2,
    });
  }
  if (r < 8 || r > 64 || p < 1 || p > 16 || keylen !== AEAD_KEY_LEN) {
    zeroBuffer(passBuf);
    throw new SlipdexError('INVALID_KDF_PARAMS', 'Invalid scrypt r/p/keylen parameters', {
      status: 422,
      exitCode: 2,
    });
  }

  let salt;
  if (saltBuf != null) {
    salt = Buffer.from(toBytesView(saltBuf, 'salt'));
  } else if (typeof params?.saltHex === 'string' && /^[0-9a-f]+$/i.test(params.saltHex)) {
    salt = Buffer.from(params.saltHex, 'hex');
  } else {
    salt = crypto.randomBytes(SCRYPT_MIN_SALT_LEN);
  }

  if (salt.byteLength < SCRYPT_MIN_SALT_LEN) {
    zeroBuffer(passBuf);
    throw new SlipdexError('INVALID_SALT', `Salt must be at least ${SCRYPT_MIN_SALT_LEN} bytes`, {
      status: 422,
      exitCode: 2,
    });
  }

  try {
    const maxmem = Math.max(64 * 1024 * 1024, 256 * N * r);
    const key = crypto.scryptSync(passBuf, salt, keylen, { N, r, p, maxmem });
    return {
      key,
      salt,
      params: {
        kdf: 'scrypt',
        N,
        r,
        p,
        keylen,
        saltHex: salt.toString('hex'),
      },
    };
  } finally {
    zeroBuffer(passBuf);
  }
}

/**
 * Encrypt plaintext using ChaCha20-Poly1305: version(1) || nonce(12) || tag(16) || ciphertext.
 * @param {Buffer | Uint8Array | string} plaintextBuf
 * @param {Buffer | Uint8Array} keyBuf
 * @param {Buffer | Uint8Array | string | null} [aadBuf]
 * @returns {Buffer}
 */
export function encryptAead(plaintextBuf, keyBuf, aadBuf = null) {
  const key = assertKeyLength(keyBuf);
  const pt = toBuffer(plaintextBuf, 'plaintext');
  const nonce = crypto.randomBytes(AEAD_NONCE_LEN);
  const cipher = crypto.createCipheriv(AEAD_ALGORITHM, key, nonce, { authTagLength: AEAD_TAG_LEN });
  if (aadBuf != null) {
    const aad = toBuffer(aadBuf, 'aad');
    if (aad.byteLength > 0) {
      cipher.setAAD(aad);
    }
  }
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([AEAD_VERSION]), nonce, tag, ct]);
}

/**
 * Decrypt and authenticate ChaCha20-Poly1305 envelope.
 * @param {Buffer | Uint8Array} blobBuf
 * @param {Buffer | Uint8Array} keyBuf
 * @param {Buffer | Uint8Array | string | null} [aadBuf]
 * @returns {Buffer}
 */
export function decryptAead(blobBuf, keyBuf, aadBuf = null) {
  let blob;
  let key;
  try {
    blob = toBytesView(blobBuf, 'ciphertext');
    key = assertKeyLength(keyBuf);
  } catch (err) {
    throw new SlipdexError('DECRYPT_FAILED', err instanceof Error ? err.message : 'Invalid ciphertext input', {
      status: 401,
    });
  }

  if (blob.byteLength < AEAD_MIN_LEN || blob[0] !== AEAD_VERSION) {
    throw new SlipdexError('DECRYPT_FAILED', 'Malformed or unsupported AEAD ciphertext envelope', {
      status: 401,
    });
  }

  const nonce = blob.subarray(1, 1 + AEAD_NONCE_LEN);
  const tag = blob.subarray(1 + AEAD_NONCE_LEN, AEAD_MIN_LEN);
  const ct = blob.subarray(AEAD_MIN_LEN);

  const decipher = crypto.createDecipheriv(AEAD_ALGORITHM, key, nonce, { authTagLength: AEAD_TAG_LEN });
  if (aadBuf != null) {
    const aad = toBuffer(aadBuf, 'aad');
    if (aad.byteLength > 0) {
      decipher.setAAD(aad);
    }
  }
  decipher.setAuthTag(tag);

  try {
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw new SlipdexError('DECRYPT_FAILED', 'Ciphertext authentication failed (wrong key, AAD, or tampered bytes)', {
      status: 401,
    });
  }
}

/**
 * Generate an X25519 keypair with its PKCS8 private key wrapped under a passphrase-derived key.
 * @param {string | Buffer | Uint8Array} passphrase
 * @returns {{ keyId: string, algorithm: string, publicKeyRaw: Buffer, encryptedPrivkey: Buffer, kdfParamsJson: string }}
 */
export function generateSealedKeypair(passphrase) {
  const keyId = `sk_${crypto.randomBytes(12).toString('hex')}`;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const publicKeyRaw = extractRawX25519PublicKey(publicKey);
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  const { key, params } = derivePassphraseKey(passphrase);

  try {
    const encryptedPrivkey = encryptAead(privDer, key, privkeyWrapAad(keyId));
    return {
      keyId,
      algorithm: SEALED_ALGORITHM,
      publicKeyRaw,
      encryptedPrivkey,
      kdfParamsJson: JSON.stringify(params),
    };
  } finally {
    zeroBuffer(privDer);
    zeroBuffer(key);
  }
}

/**
 * Generate an X25519 keypair wrapped under a 32-byte raw bootstrap key until a human passphrase is set.
 * @param {Buffer | Uint8Array} rawKeyBuf
 * @returns {{ keyId: string, algorithm: string, publicKeyRaw: Buffer, encryptedPrivkey: Buffer, kdfParamsJson: string }}
 */
export function generateSealedKeypairWithRawKey(rawKeyBuf) {
  const key = assertKeyLength(rawKeyBuf);
  const keyId = `sk_${crypto.randomBytes(12).toString('hex')}`;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const publicKeyRaw = extractRawX25519PublicKey(publicKey);
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });

  try {
    const encryptedPrivkey = encryptAead(privDer, key, privkeyWrapAad(keyId));
    return {
      keyId,
      algorithm: SEALED_ALGORITHM,
      publicKeyRaw,
      encryptedPrivkey,
      kdfParamsJson: JSON.stringify({ kdf: 'bootstrap-file', version: 1 }),
    };
  } finally {
    zeroBuffer(privDer);
  }
}

/**
 * Re-wrap an existing unlocked X25519 private KeyObject under a human passphrase.
 * @param {crypto.KeyObject} privateKeyObj
 * @param {string | Buffer | Uint8Array} passphrase
 * @param {string} keyId
 * @returns {{ encryptedPrivkey: Buffer, kdfParamsJson: string }}
 */
export function rewrapSealedPrivateKey(privateKeyObj, passphrase, keyId) {
  if (!privateKeyObj || privateKeyObj.type !== 'private' || privateKeyObj.asymmetricKeyType !== 'x25519') {
    throw new SlipdexError('INVALID_PRIVATE_KEY', 'Expected an X25519 private KeyObject', {
      status: 422,
      exitCode: 2,
    });
  }
  const privDer = privateKeyObj.export({ type: 'pkcs8', format: 'der' });
  const { key, params } = derivePassphraseKey(passphrase);
  try {
    const encryptedPrivkey = encryptAead(privDer, key, privkeyWrapAad(keyId));
    return {
      encryptedPrivkey,
      kdfParamsJson: JSON.stringify(params),
    };
  } finally {
    zeroBuffer(privDer);
    zeroBuffer(key);
  }
}

/**
 * Unlock a passphrase-wrapped X25519 private key in memory.
 * @param {Buffer | Uint8Array} encryptedPrivkeyBuf
 * @param {string | Buffer | Uint8Array} passphrase
 * @param {string | object} kdfParamsJson
 * @param {string} keyId
 * @returns {crypto.KeyObject}
 */
export function unlockSealedPrivateKey(encryptedPrivkeyBuf, passphrase, kdfParamsJson, keyId) {
  let params;
  try {
    params = typeof kdfParamsJson === 'string' ? JSON.parse(kdfParamsJson) : kdfParamsJson;
  } catch {
    throw new SlipdexError('DECRYPT_FAILED', 'Corrupted KDF parameters JSON', { status: 401 });
  }
  if (!params || params.kdf !== 'scrypt' || typeof params.saltHex !== 'string') {
    throw new SlipdexError('DECRYPT_FAILED', 'Unsupported or invalid sealed key KDF metadata', { status: 401 });
  }

  let key = null;
  let privDer = null;
  try {
    const salt = Buffer.from(params.saltHex, 'hex');
    const derived = derivePassphraseKey(passphrase, salt, params);
    key = derived.key;
    privDer = decryptAead(encryptedPrivkeyBuf, key, privkeyWrapAad(keyId));
    const privKeyObj = crypto.createPrivateKey({ key: privDer, format: 'der', type: 'pkcs8' });
    if (privKeyObj.asymmetricKeyType !== 'x25519') {
      throw new SlipdexError('DECRYPT_FAILED', 'Decrypted key is not X25519', { status: 401 });
    }
    return privKeyObj;
  } catch (err) {
    if (err instanceof SlipdexError) throw err;
    throw new SlipdexError('DECRYPT_FAILED', 'Failed to unlock sealed private key', { status: 401 });
  } finally {
    zeroBuffer(key);
    zeroBuffer(privDer);
  }
}

/**
 * Unlock a bootstrap-key-wrapped X25519 private key in memory.
 * @param {Buffer | Uint8Array} encryptedPrivkeyBuf
 * @param {Buffer | Uint8Array} rawKeyBuf
 * @param {string} keyId
 * @returns {crypto.KeyObject}
 */
export function unlockSealedPrivateKeyWithRawKey(encryptedPrivkeyBuf, rawKeyBuf, keyId) {
  let privDer = null;
  try {
    const key = assertKeyLength(rawKeyBuf);
    privDer = decryptAead(encryptedPrivkeyBuf, key, privkeyWrapAad(keyId));
    const privKeyObj = crypto.createPrivateKey({ key: privDer, format: 'der', type: 'pkcs8' });
    if (privKeyObj.asymmetricKeyType !== 'x25519') {
      throw new SlipdexError('DECRYPT_FAILED', 'Decrypted key is not X25519', { status: 401 });
    }
    return privKeyObj;
  } catch (err) {
    if (err instanceof SlipdexError) throw err;
    throw new SlipdexError('DECRYPT_FAILED', 'Failed to unlock bootstrap-wrapped sealed key', { status: 401 });
  } finally {
    zeroBuffer(privDer);
  }
}

/**
 * Seal a UTF-8 string to a raw X25519 public key using ephemeral ECDH + HKDF-SHA256 + ChaCha20-Poly1305.
 * @param {string} plaintextUtf8
 * @param {Buffer | Uint8Array} publicKeyRawBuf
 * @param {string} keyId
 * @returns {Buffer}
 */
export function sealPayload(plaintextUtf8, publicKeyRawBuf, keyId) {
  if (typeof plaintextUtf8 !== 'string') {
    throw new SlipdexError('INVALID_CRYPTO_INPUT', 'sealPayload expects a UTF-8 string', {
      status: 422,
      exitCode: 2,
    });
  }
  const recipientPub = importRawX25519PublicKey(publicKeyRawBuf);
  const info = sealedInfo(keyId);
  const eph = crypto.generateKeyPairSync('x25519');
  const ephPubRaw = extractRawX25519PublicKey(eph.publicKey);
  const hkdfSalt = crypto.randomBytes(HKDF_SALT_LEN);
  const ptBuf = Buffer.from(plaintextUtf8, 'utf8');

  let sharedSecret = null;
  let derivedKey = null;
  try {
    sharedSecret = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: recipientPub });
    const derivedAb = crypto.hkdfSync('sha256', sharedSecret, hkdfSalt, info, AEAD_KEY_LEN);
    derivedKey = Buffer.from(derivedAb);
    const aad = Buffer.concat([Buffer.from([SEALED_VERSION]), ephPubRaw, hkdfSalt, info]);
    const aeadBlob = encryptAead(ptBuf, derivedKey, aad);
    return Buffer.concat([Buffer.from([SEALED_VERSION]), ephPubRaw, hkdfSalt, aeadBlob]);
  } finally {
    zeroBuffer(sharedSecret);
    zeroBuffer(derivedKey);
    zeroBuffer(ptBuf);
  }
}

/**
 * Unseal an X25519 + HKDF-SHA256 + ChaCha20-Poly1305 payload using an unlocked X25519 private KeyObject.
 * @param {Buffer | Uint8Array} ciphertextBuf
 * @param {crypto.KeyObject} privateKeyObj
 * @param {string} keyId
 * @returns {string}
 */
export function unsealPayload(ciphertextBuf, privateKeyObj, keyId) {
  if (!privateKeyObj || privateKeyObj.type !== 'private' || privateKeyObj.asymmetricKeyType !== 'x25519') {
    throw new SlipdexError('DECRYPT_FAILED', 'Invalid X25519 private key', { status: 401 });
  }
  const info = sealedInfo(keyId);
  let blob;
  try {
    blob = toBytesView(ciphertextBuf, 'ciphertext');
  } catch {
    throw new SlipdexError('DECRYPT_FAILED', 'Invalid sealed ciphertext buffer', { status: 401 });
  }

  if (blob.byteLength < SEALED_MIN_LEN || blob[0] !== SEALED_VERSION) {
    throw new SlipdexError('DECRYPT_FAILED', 'Malformed or unsupported sealed payload envelope', { status: 401 });
  }

  const ephPubRaw = blob.subarray(1, 1 + X25519_RAW_LEN);
  const hkdfSalt = blob.subarray(1 + X25519_RAW_LEN, 1 + X25519_RAW_LEN + HKDF_SALT_LEN);
  const aeadBlob = blob.subarray(1 + X25519_RAW_LEN + HKDF_SALT_LEN);

  let sharedSecret = null;
  let derivedKey = null;
  let ptBuf = null;
  try {
    const ephPub = importRawX25519PublicKey(ephPubRaw);
    sharedSecret = crypto.diffieHellman({ privateKey: privateKeyObj, publicKey: ephPub });
    const derivedAb = crypto.hkdfSync('sha256', sharedSecret, hkdfSalt, info, AEAD_KEY_LEN);
    derivedKey = Buffer.from(derivedAb);
    const aad = Buffer.concat([Buffer.from([SEALED_VERSION]), ephPubRaw, hkdfSalt, info]);
    ptBuf = decryptAead(aeadBlob, derivedKey, aad);
    return ptBuf.toString('utf8');
  } catch (err) {
    if (err instanceof SlipdexError) throw err;
    throw new SlipdexError('DECRYPT_FAILED', 'Unable to unseal payload', { status: 401 });
  } finally {
    zeroBuffer(sharedSecret);
    zeroBuffer(derivedKey);
    zeroBuffer(ptBuf);
  }
}
