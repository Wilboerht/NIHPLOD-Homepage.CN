"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var src_exports = {};
__export(src_exports, {
  OAuthError: () => OAuthError,
  SsoClient: () => SsoClient,
  SsoError: () => SsoError,
  clearAllSsoData: () => clearAllSsoData,
  clearVerifiersForClients: () => clearVerifiersForClients,
  createSecureStorage: () => createSecureStorage,
  generateCodeChallenge: () => generateCodeChallenge,
  generateCodeVerifier: () => generateCodeVerifier,
  generateState: () => generateState,
  getLogoutState: () => getLogoutState,
  getOAuthState: () => getOAuthState,
  getPkceVerifier: () => getPkceVerifier,
  getReturnUrl: () => getReturnUrl,
  getTokenData: () => getTokenData,
  getTokenStorage: () => getTokenStorage,
  isTrustedReturnUrl: () => isTrustedReturnUrl,
  mapOAuthErrorToSsoCode: () => mapOAuthErrorToSsoCode,
  removeLogoutState: () => removeLogoutState,
  removeOAuthState: () => removeOAuthState,
  removePkceVerifier: () => removePkceVerifier,
  removeReturnUrl: () => removeReturnUrl,
  removeTokenData: () => removeTokenData,
  saveLogoutState: () => saveLogoutState,
  saveOAuthState: () => saveOAuthState,
  savePkceVerifier: () => savePkceVerifier,
  saveReturnUrl: () => saveReturnUrl,
  saveTokenData: () => saveTokenData,
  setTokenStorage: () => setTokenStorage,
  timingSafeEqualString: () => timingSafeEqualString
});
module.exports = __toCommonJS(src_exports);

// src/core/errors.ts
function mapOAuthErrorToSsoCode(oauthError, context = "token_exchange") {
  switch (oauthError) {
    case "invalid_grant":
      return context === "refresh" ? "session_expired" : "authorization_code_expired";
    case "invalid_client":
      return "client_disabled";
    case "access_denied":
      return "user_denied_authorization";
    case "server_error":
      return "sso_server_error";
    case "rate_limited":
      return "rate_limited";
    case "invalid_scope":
    case "invalid_request":
    case "unauthorized_client":
    case "unsupported_grant_type":
    default:
      return "token_request_failed";
  }
}
var SsoError = class extends Error {
  constructor(code, description, cause) {
    super(`[SSO SDK] ${code}: ${description}`);
    this.name = "SsoError";
    this.code = code;
    this.description = description;
    this.cause = cause;
  }
};
var OAuthError = class extends Error {
  constructor(code, description, uri) {
    super(`[OAuth] ${code}: ${description}`);
    this.name = "OAuthError";
    this.code = code;
    this.description = description;
    this.uri = uri;
  }
};

// src/core/pkce.ts
var VALID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
function generateRandomString(length) {
  const mask = 198;
  let result = "";
  while (result.length < length) {
    const chunkSize = Math.min(length * 2, 256);
    const array = new Uint8Array(chunkSize);
    crypto.getRandomValues(array);
    for (let i = 0; i < chunkSize && result.length < length; i++) {
      if (array[i] >= mask) continue;
      result += VALID_CHARS[array[i] % VALID_CHARS.length];
    }
  }
  return result;
}
function generateCodeVerifier(length = 64) {
  if (length < 43 || length > 128) {
    throw new Error("code_verifier length must be between 43 and 128");
  }
  return generateRandomString(length);
}
async function generateCodeChallenge(codeVerifier) {
  const encoder = new TextEncoder();
  const data = encoder.encode(codeVerifier);
  const hash = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(hash);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function generateState() {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return Array.from(array, (b) => b.toString(16).padStart(2, "0")).join("");
}

// src/core/storage.ts
var STORAGE_PREFIX = "nihplod_sso_";
var TOKEN_KEY = "token";
var VERIFIER_KEY_PREFIX = "pkce_verifier_";
var STATE_KEY = "oauth_state";
var NONCE_KEY = "oidc_nonce";
var RETURN_URL_KEY = "return_url";
var LOGOUT_STATE_KEY = "logout_state";
var SILENT_PROBE_KEY = "silent_probe";
var PENDING_REVOCATION_KEY = "pending_revocation";
function buildKey(base, clientId) {
  return clientId ? `${base}:${clientId}` : base;
}
var localStorageAdapter = {
  get(key) {
    try {
      if (typeof localStorage === "undefined") return null;
      return localStorage.getItem(STORAGE_PREFIX + key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(STORAGE_PREFIX + key, value);
    } catch (err) {
      console.warn(
        `[SSO SDK] localStorage \u5199\u5165\u5931\u8D25\uFF08${err instanceof Error ? err.name : String(err)}\uFF09\uFF0C\u6570\u636E\u672A\u6301\u4E45\u5316`
      );
    }
  },
  remove(key) {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.removeItem(STORAGE_PREFIX + key);
    } catch {
    }
  },
  keys() {
    try {
      if (typeof localStorage === "undefined") return [];
      const result = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(STORAGE_PREFIX)) result.push(key.slice(STORAGE_PREFIX.length));
      }
      return result;
    } catch {
      return [];
    }
  }
};
function createSessionStorageAdapter() {
  const fallback = /* @__PURE__ */ new Map();
  return {
    get(key) {
      try {
        if (typeof sessionStorage !== "undefined") {
          return sessionStorage.getItem(STORAGE_PREFIX + key) ?? fallback.get(key) ?? null;
        }
      } catch {
      }
      return fallback.get(key) ?? null;
    },
    set(key, value) {
      try {
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.setItem(STORAGE_PREFIX + key, value);
          return;
        }
      } catch {
      }
      fallback.set(key, value);
    },
    remove(key) {
      fallback.delete(key);
      try {
        if (typeof sessionStorage === "undefined") return;
        sessionStorage.removeItem(STORAGE_PREFIX + key);
      } catch {
      }
    },
    keys() {
      const result = new Set(fallback.keys());
      try {
        if (typeof sessionStorage !== "undefined") {
          for (let i = 0; i < sessionStorage.length; i++) {
            const key = sessionStorage.key(i);
            if (key?.startsWith(STORAGE_PREFIX)) result.add(key.slice(STORAGE_PREFIX.length));
          }
        }
      } catch {
      }
      return [...result];
    }
  };
}
var _transient = createSessionStorageAdapter();
function createSecureStorage(options = {}) {
  return options.persist ? localStorageAdapter : createSessionStorageAdapter();
}
var _storage = createSessionStorageAdapter();
function setTokenStorage(storage) {
  _storage = storage;
}
function getTokenStorage() {
  return _storage;
}
function saveTokenData(data, clientId) {
  _storage.set(buildKey(TOKEN_KEY, clientId), JSON.stringify(data));
}
function getTokenData(clientId) {
  const raw = _storage.get(buildKey(TOKEN_KEY, clientId));
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
function removeTokenData(clientId) {
  _storage.remove(buildKey(TOKEN_KEY, clientId));
}
function getPendingRevocationTokens(clientId) {
  try {
    const parsed = JSON.parse(_transient.get(buildKey(PENDING_REVOCATION_KEY, clientId)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((token) => typeof token === "string" && !!token) : [];
  } catch {
    return [];
  }
}
function savePendingRevocationTokens(clientId, tokens) {
  const unique = [...new Set(tokens.filter(Boolean))].slice(-20);
  const key = buildKey(PENDING_REVOCATION_KEY, clientId);
  if (unique.length === 0) _transient.remove(key);
  else _transient.set(key, JSON.stringify(unique));
}
function removePendingRevocationTokens(clientId) {
  _transient.remove(buildKey(PENDING_REVOCATION_KEY, clientId));
}
function savePkceVerifier(clientId, verifier) {
  _transient.set(VERIFIER_KEY_PREFIX + clientId, verifier);
}
function getPkceVerifier(clientId) {
  return _transient.get(VERIFIER_KEY_PREFIX + clientId);
}
function removePkceVerifier(clientId) {
  _transient.remove(VERIFIER_KEY_PREFIX + clientId);
}
function saveOAuthState(state, clientId) {
  _transient.set(buildKey(STATE_KEY, clientId), state);
}
function getOAuthState(clientId) {
  return _transient.get(buildKey(STATE_KEY, clientId));
}
function removeOAuthState(clientId) {
  _transient.remove(buildKey(STATE_KEY, clientId));
}
function saveOAuthNonce(nonce, clientId) {
  _transient.set(buildKey(NONCE_KEY, clientId), nonce);
}
function getOAuthNonce(clientId) {
  return _transient.get(buildKey(NONCE_KEY, clientId));
}
function removeOAuthNonce(clientId) {
  _transient.remove(buildKey(NONCE_KEY, clientId));
}
function saveLogoutState(state, clientId) {
  _transient.set(buildKey(LOGOUT_STATE_KEY, clientId), state);
}
function getLogoutState(clientId) {
  return _transient.get(buildKey(LOGOUT_STATE_KEY, clientId));
}
function removeLogoutState(clientId) {
  _transient.remove(buildKey(LOGOUT_STATE_KEY, clientId));
}
function saveReturnUrl(url, clientId) {
  _transient.set(buildKey(RETURN_URL_KEY, clientId), url);
}
function getReturnUrl(clientId) {
  return _transient.get(buildKey(RETURN_URL_KEY, clientId));
}
function removeReturnUrl(clientId) {
  _transient.remove(buildKey(RETURN_URL_KEY, clientId));
}
function saveSilentProbe(state, clientId) {
  _transient.set(buildKey(SILENT_PROBE_KEY, clientId), state);
}
function getSilentProbe(clientId) {
  return _transient.get(buildKey(SILENT_PROBE_KEY, clientId));
}
function removeSilentProbe(clientId) {
  _transient.remove(buildKey(SILENT_PROBE_KEY, clientId));
}
function clearAllSsoData(clientId) {
  if (clientId) {
    removeTokenData(clientId);
    removePendingRevocationTokens(clientId);
    removeOAuthState(clientId);
    removeOAuthNonce(clientId);
    removeReturnUrl(clientId);
    removeLogoutState(clientId);
    removeSilentProbe(clientId);
    removePkceVerifier(clientId);
    removePkceVerifier(`${clientId}_popup_nonce`);
    return;
  }
  removeTokenData();
  removeOAuthState();
  removeOAuthNonce();
  removeReturnUrl();
  removeLogoutState();
  removeSilentProbe();
  const stores = [];
  try {
    if (typeof sessionStorage !== "undefined") stores.push(sessionStorage);
  } catch {
  }
  try {
    if (typeof localStorage !== "undefined") stores.push(localStorage);
  } catch {
  }
  const abstractKeys = /* @__PURE__ */ new Set();
  for (const store of stores) {
    const keys = [];
    try {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
      }
    } catch {
      continue;
    }
    for (const key of keys) {
      abstractKeys.add(key.slice(STORAGE_PREFIX.length));
      try {
        store.removeItem(key);
      } catch {
      }
    }
  }
  for (const store of [_transient, _storage]) {
    try {
      for (const key of store.keys?.() ?? []) abstractKeys.add(key);
    } catch {
    }
  }
  for (const key of abstractKeys) {
    _transient.remove(key);
    _storage.remove(key);
  }
}
function clearVerifiersForClients(clientIds) {
  for (const clientId of clientIds) {
    _transient.remove(VERIFIER_KEY_PREFIX + clientId);
  }
}

// src/core/security.ts
var UNSAFE_URL_CHAR_PATTERN = /[\\\u0000-\u001F\u007F]/;
function isTrustedReturnUrl(url, currentOrigin) {
  if (!url) return false;
  if (UNSAFE_URL_CHAR_PATTERN.test(url)) return false;
  if (url.startsWith("//")) return false;
  if (url.startsWith("/")) return true;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    return parsed.origin === currentOrigin;
  } catch {
    return false;
  }
}
function timingSafeEqualString(a, b) {
  const ba = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ba.length === 0 || bb.length === 0) return ba.length === bb.length;
  const len = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= ba[i % ba.length] ^ bb[i % bb.length];
  }
  return diff === 0;
}

// src/core/id-token.ts
var _crypto = typeof crypto !== "undefined" && crypto.subtle ? crypto : null;
function getCrypto() {
  return _crypto ?? null;
}
function base64UrlDecode(input) {
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(base64.length + (4 - base64.length % 4) % 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
function decodeJwtPayload(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const json = new TextDecoder().decode(base64UrlDecode(parts[1]));
    return JSON.parse(json);
  } catch {
    return null;
  }
}
function decodeJwtHeader(token) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const json = new TextDecoder().decode(base64UrlDecode(parts[0]));
    return JSON.parse(json);
  } catch {
    return null;
  }
}
function normalizeIssuer(url) {
  return url.replace(/\/+$/, "");
}
var cachedJwks = null;
var cachedDiscovery = null;
var JWKS_CACHE_TTL_MS = 5 * 60 * 1e3;
var FETCH_TIMEOUT_MS = 1e4;
async function fetchDiscoveryDoc(baseUrl) {
  const now = Date.now();
  if (cachedDiscovery && cachedDiscovery.baseUrl === baseUrl && now - cachedDiscovery.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cachedDiscovery.doc;
  }
  try {
    const res = await fetch(`${baseUrl}/api/oauth/.well-known/openid-configuration`, {
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    });
    if (!res.ok) return null;
    const doc = await res.json();
    cachedDiscovery = { baseUrl, doc, fetchedAt: now };
    return doc;
  } catch {
    return null;
  }
}
async function fetchJwks(baseUrl, options = {}) {
  const now = Date.now();
  if (!options.forceRefresh && cachedJwks && cachedJwks.baseUrl === baseUrl && now - cachedJwks.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cachedJwks.jwks;
  }
  const discovery = await fetchDiscoveryDoc(baseUrl);
  let jwksUri = `${baseUrl}/api/oauth/jwks`;
  if (discovery?.jwks_uri) {
    try {
      if (new URL(discovery.jwks_uri).origin === new URL(baseUrl).origin) {
        jwksUri = discovery.jwks_uri;
      } else {
        console.warn(
          "[SSO SDK] Discovery \u7684 jwks_uri \u4E0E ssoBaseUrl \u4E0D\u540C\u6E90\uFF0C\u5DF2\u5FFD\u7565\u5E76\u4F7F\u7528\u9ED8\u8BA4 JWKS \u7AEF\u70B9"
        );
      }
    } catch {
    }
  }
  try {
    const res = await fetch(jwksUri, {
      redirect: "error",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      ...options.forceRefresh ? { cache: "no-cache" } : {}
    });
    if (!res.ok) return null;
    const jwks = await res.json();
    cachedJwks = { baseUrl, jwks, fetchedAt: now };
    return jwks;
  } catch {
    return null;
  }
}
async function verifyRs256Signature(token, jwk) {
  try {
    const [headerB64, payloadB64, signature] = token.split(".");
    if (!signature || !jwk.n || !jwk.e) return false;
    const c = getCrypto();
    if (!c) return false;
    const cryptoKey = await c.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: false },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const signatureBytes = base64UrlDecode(signature);
    const data = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    return await c.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signatureBytes,
      data
    );
  } catch {
    return false;
  }
}
async function computeAtHash(accessToken) {
  const c = getCrypto();
  if (!c) return "";
  const hash = await c.subtle.digest("SHA-256", new TextEncoder().encode(accessToken));
  const bytes = new Uint8Array(hash);
  const half = bytes.slice(0, bytes.length / 2);
  let binary = "";
  for (const b of half) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function validateIdToken(idToken, accessToken, expectedIssuer, expectedClientId, options = {}) {
  const { rejectHs256WhenRs256Available = true, expectedNonce } = options;
  const header = decodeJwtHeader(idToken);
  if (!header) {
    throw new SsoError("id_token_invalid", "ID Token \u683C\u5F0F\u9519\u8BEF");
  }
  const alg = header.alg;
  if (typeof alg !== "string" || alg !== "RS256" && alg !== "HS256") {
    throw new SsoError("id_token_unsupported_alg", `\u4E0D\u652F\u6301\u7684 ID Token \u7B7E\u540D\u7B97\u6CD5: ${alg}`);
  }
  const baseUrl = normalizeIssuer(expectedIssuer);
  const discovery = await fetchDiscoveryDoc(baseUrl);
  const normalizedIssuer = normalizeIssuer(discovery?.issuer || baseUrl);
  if (alg === "RS256") {
    const jwks = await fetchJwks(baseUrl);
    if (!jwks) {
      throw new SsoError("id_token_invalid_signature", "\u65E0\u6CD5\u83B7\u53D6 JWKS \u9A8C\u8BC1 ID Token \u7B7E\u540D");
    }
    const kid = typeof header.kid === "string" ? header.kid : void 0;
    const matchCandidates = (set) => set.keys.filter(
      (k) => k.kty === "RSA" && k.alg === "RS256" && k.use === "sig" && (kid ? k.kid === kid : true)
    );
    const verifyAny = async (keys) => {
      for (const key of keys) {
        if (await verifyRs256Signature(idToken, key)) return true;
      }
      return false;
    };
    let candidates = matchCandidates(jwks);
    let validSig = candidates.length > 0 ? await verifyAny(candidates) : false;
    if (candidates.length === 0 || !validSig) {
      const freshJwks = await fetchJwks(baseUrl, { forceRefresh: true });
      if (freshJwks) {
        candidates = matchCandidates(freshJwks);
        validSig = candidates.length > 0 ? await verifyAny(candidates) : false;
      }
    }
    if (candidates.length === 0) {
      throw new SsoError("id_token_invalid_signature", "JWKS \u4E2D\u672A\u627E\u5230\u5339\u914D\u7684 RS256 \u516C\u94A5");
    }
    if (!validSig) {
      throw new SsoError("id_token_invalid_signature", "ID Token \u7B7E\u540D\u9A8C\u8BC1\u5931\u8D25");
    }
  }
  if (alg === "HS256") {
    if (rejectHs256WhenRs256Available) {
      const jwks = await fetchJwks(baseUrl);
      const hasRs256 = jwks?.keys?.some((k) => k.alg === "RS256" && k.use === "sig");
      if (hasRs256) {
        throw new SsoError("id_token_unsupported_alg", "SSO \u4E2D\u5FC3\u5DF2\u914D\u7F6E RS256\uFF0C\u62D2\u7EDD HS256 ID Token");
      }
    }
    throw new SsoError(
      "id_token_hs256_unsupported",
      "ID Token \u4F7F\u7528 HS256 \u5BF9\u79F0\u7B7E\u540D\uFF0CSDK \u65E0\u6CD5\u5B89\u5168\u9A8C\u8BC1\u3002\u8BF7\u8054\u7CFB\u7BA1\u7406\u5458\u5728 SSO \u4E3B\u7AD9\u914D\u7F6E RS256 \u5BC6\u94A5\u5BF9\uFF08JWT_ID_TOKEN_PRIVATE_KEY / JWT_ID_TOKEN_PUBLIC_KEY\uFF09\u540E\u91CD\u65B0\u7B7E\u53D1\u3002"
    );
  }
  const payload = decodeJwtPayload(idToken);
  if (!payload) {
    throw new SsoError("id_token_invalid", "ID Token payload \u89E3\u6790\u5931\u8D25");
  }
  const tokenIssuer = typeof payload.iss === "string" ? normalizeIssuer(payload.iss) : "";
  if (tokenIssuer !== normalizedIssuer) {
    throw new SsoError("id_token_issuer_mismatch", "ID Token issuer \u4E0D\u5339\u914D");
  }
  const aud = payload.aud;
  const audList = Array.isArray(aud) ? aud : typeof aud === "string" ? [aud] : [];
  if (!audList.includes(expectedClientId)) {
    throw new SsoError("id_token_audience_mismatch", "ID Token audience \u4E0D\u5339\u914D");
  }
  if (audList.length > 1 && payload.azp !== expectedClientId) {
    throw new SsoError(
      "id_token_audience_mismatch",
      "ID Token \u591A audience \u65F6 azp \u5FC5\u987B\u4E3A\u5F53\u524D client"
    );
  }
  if (typeof payload.exp !== "number") {
    throw new SsoError("id_token_invalid", "ID Token \u7F3A\u5C11 exp \u58F0\u660E");
  }
  if (Date.now() >= payload.exp * 1e3 + 6e4) {
    throw new SsoError("id_token_expired", "ID Token \u5DF2\u8FC7\u671F");
  }
  if (typeof payload.iat !== "number") {
    throw new SsoError("id_token_invalid", "ID Token \u7F3A\u5C11 iat \u58F0\u660E");
  }
  if (payload.iat * 1e3 > Date.now() + 6e4) {
    throw new SsoError("id_token_invalid", "ID Token iat \u5728\u672A\u6765\uFF0C\u7591\u4F3C\u4F2A\u9020\u6216\u65F6\u949F\u5F02\u5E38");
  }
  if (typeof payload.sub !== "string" || !payload.sub) {
    throw new SsoError("id_token_missing_sub", "ID Token \u7F3A\u5C11 sub");
  }
  if (typeof payload.at_hash === "string" && payload.at_hash) {
    const actual = await computeAtHash(accessToken);
    if (!timingSafeEqualString(actual, payload.at_hash)) {
      throw new SsoError("id_token_at_hash_mismatch", "ID Token at_hash \u4E0D\u5339\u914D");
    }
  }
  if (expectedNonce !== void 0) {
    const tokenNonce = typeof payload.nonce === "string" ? payload.nonce : "";
    if (!tokenNonce || !timingSafeEqualString(expectedNonce, tokenNonce)) {
      throw new SsoError("id_token_nonce_mismatch", "ID Token nonce \u4E0D\u5339\u914D");
    }
  } else if (typeof payload.nonce === "string" && payload.nonce) {
    throw new SsoError(
      "id_token_nonce_mismatch",
      "ID Token \u643A\u5E26 nonce \u4F46\u672C\u5730\u65E0\u671F\u671B\u503C\uFF08\u53EF\u80FD\u975E\u672C\u6B21\u767B\u5F55\u4F1A\u8BDD\u7B7E\u53D1\uFF09"
    );
  }
  return { sub: payload.sub };
}

// src/core/http.ts
var REQUEST_TIMEOUT_MS = 1e4;
async function fetchWithTimeout(input, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, {
      ...init,
      redirect: init.redirect ?? "error",
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

// src/core/SsoClient.ts
var REVOKE_TIMEOUT_MS = 3e3;
var EXPIRY_SKEW_MS = 1e4;
function assertValidTokenResponse(data, requireRefreshToken) {
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new SsoError("token_request_failed", "Token \u54CD\u5E94\u7F3A\u5C11 access_token");
  }
  if (typeof data.expires_in !== "number" || !Number.isFinite(data.expires_in) || data.expires_in <= 0) {
    throw new SsoError(
      "token_request_failed",
      `Token \u54CD\u5E94 expires_in \u975E\u6CD5: ${String(data.expires_in)}`
    );
  }
  if (requireRefreshToken && (typeof data.refresh_token !== "string" || !data.refresh_token)) {
    throw new SsoError(
      "token_request_failed",
      "Token \u54CD\u5E94\u7F3A\u5C11 refresh_token\uFF08authorization_code \u4EA4\u6362\u5FC5\u987B\u8FD4\u56DE\uFF09"
    );
  }
}
var SILENT_PROBE_ERRORS = /* @__PURE__ */ new Set(["login_required", "consent_required", "interaction_required"]);
var _SsoClient = class _SsoClient {
  constructor(config) {
    this._discovery = null;
    this._discoveryFetchedAt = 0;
    this._refreshLock = null;
    /** Discovery 端点 origin 校验失败只告警一次（拒绝的文档不缓存，避免每次调用刷屏） */
    this._discoveryOriginWarned = false;
    if (!config.clientId) throw new SsoError("invalid_config", "clientId \u4E0D\u80FD\u4E3A\u7A7A");
    if (!config.redirectUri) throw new SsoError("invalid_config", "redirectUri \u4E0D\u80FD\u4E3A\u7A7A");
    if (!config.ssoBaseUrl) throw new SsoError("invalid_config", "ssoBaseUrl \u4E0D\u80FD\u4E3A\u7A7A");
    const base = config.ssoBaseUrl.replace(/\/+$/, "");
    this.config = { ...config, ssoBaseUrl: base };
    this._serverBase = (config.serverBaseUrl ?? base).replace(/\/+$/, "");
  }
  // ============================================
  // 调试日志
  // ============================================
  /**
   * 调试日志（config.debug=true 时输出，前缀 [SSO SDK]）：
   * 覆盖登录发起 / 回调结果 / 刷新失败 / 登出等关键节点，便于接入方定位问题。
   * 不会输出 token/授权码等敏感值。
   */
  debugLog(...args) {
    if (this.config.debug) {
      console.warn("[SSO SDK]", ...args);
    }
  }
  // ============================================
  // 内部方法
  // ============================================
  /**
   * 校验 Discovery 文档端点 origin（防文档被篡改后 token/code 被导向攻击者服务器）：
   * - authorization_endpoint 必须与 ssoBaseUrl 同源（浏览器跳转目标）；
   * - token_endpoint / userinfo_endpoint 必须与 ssoBaseUrl 同源，
   *   或（配置了 serverBaseUrl 时）与内网地址同源。
   * 任一不匹配：告警并返回 null（上层回退到默认端点，fail-safe）。
   * 可通过 config.allowCrossOriginDiscoveryEndpoints 关闭（见配置项警告）。
   */
  _sanitizeDiscovery(d) {
    if (this.config.allowCrossOriginDiscoveryEndpoints) return d;
    const allowedOrigins = /* @__PURE__ */ new Set();
    try {
      allowedOrigins.add(new URL(this.config.ssoBaseUrl).origin);
      allowedOrigins.add(new URL(this._serverBase).origin);
    } catch {
      return null;
    }
    const sameOrigin = (endpoint) => {
      try {
        return allowedOrigins.has(new URL(endpoint).origin);
      } catch {
        return false;
      }
    };
    const publicOrigin = new URL(this.config.ssoBaseUrl).origin;
    let authorizationOk = false;
    try {
      authorizationOk = new URL(d.authorization_endpoint).origin === publicOrigin;
    } catch {
      authorizationOk = false;
    }
    const bad = [];
    if (!authorizationOk) bad.push("authorization_endpoint");
    if (!sameOrigin(d.token_endpoint)) bad.push("token_endpoint");
    if (!sameOrigin(d.userinfo_endpoint)) bad.push("userinfo_endpoint");
    if (d.jwks_uri && !sameOrigin(d.jwks_uri)) bad.push("jwks_uri");
    if (d.revocation_endpoint && !sameOrigin(d.revocation_endpoint)) {
      bad.push("revocation_endpoint");
    }
    if (d.introspection_endpoint && !sameOrigin(d.introspection_endpoint)) {
      bad.push("introspection_endpoint");
    }
    if (d.end_session_endpoint) {
      try {
        if (new URL(d.end_session_endpoint).origin !== publicOrigin) {
          bad.push("end_session_endpoint");
        }
      } catch {
        bad.push("end_session_endpoint");
      }
    }
    if (bad.length > 0) {
      if (!this._discoveryOriginWarned) {
        this._discoveryOriginWarned = true;
        console.warn(
          `[SSO SDK] OIDC Discovery \u7AEF\u70B9 origin \u4E0E ssoBaseUrl/serverBaseUrl \u4E0D\u5339\u914D\uFF08${bad.join(", ")}\uFF09\uFF0C\u5DF2\u56DE\u9000\u5230\u9ED8\u8BA4\u7AEF\u70B9\u3002\u82E5 SSO \u4E2D\u5FC3\u786E\u5B9E\u6258\u7BA1\u8DE8\u6E90\u7AEF\u70B9\uFF0C\u8BF7\u8BBE\u7F6E allowCrossOriginDiscoveryEndpoints: true`
        );
      }
      return null;
    }
    return d;
  }
  /**
   * 获取 OIDC Discovery 文档（带缓存 + 超时）
   *
   * 缓存 5 分钟，超时 10 秒。
   * 失败时返回 null（上层调用方回退到硬编码默认端点）。
   */
  async _getDiscovery() {
    const now = Date.now();
    if (this._discovery && now - this._discoveryFetchedAt < _SsoClient.DISCOVERY_TTL_MS) {
      return this._discovery;
    }
    const url = `${this._serverBase}/api/oauth/.well-known/openid-configuration`;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), _SsoClient.DISCOVERY_TIMEOUT_MS);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);
      if (!res.ok) {
        console.warn(`[SSO SDK] OIDC Discovery \u8BF7\u6C42\u5931\u8D25: HTTP ${res.status}, \u56DE\u9000\u5230\u9ED8\u8BA4\u7AEF\u70B9`);
        return null;
      }
      const doc = await res.json();
      const sanitized = this._sanitizeDiscovery(doc);
      if (!sanitized) return null;
      this._discovery = sanitized;
      this._discoveryFetchedAt = now;
      return this._discovery;
    } catch (err) {
      console.warn(
        `[SSO SDK] OIDC Discovery \u8BF7\u6C42\u5F02\u5E38: ${err instanceof Error ? err.message : String(err)}, \u56DE\u9000\u5230\u9ED8\u8BA4\u7AEF\u70B9`
      );
      return this._discovery || null;
    }
  }
  /** 获取 authorize 端点 URL（优先 Discovery，回退默认） */
  async _getAuthorizeEndpoint() {
    const d = await this._getDiscovery();
    if (d) return d.authorization_endpoint;
    return `${this.config.ssoBaseUrl}/api/oauth/authorize`;
  }
  /** 获取 token 端点 URL（服务器间调用：serverBaseUrl 直连优先，其次 Discovery，回退默认） */
  async _getTokenEndpoint() {
    if (this.config.serverBaseUrl) return `${this._serverBase}/api/oauth/token`;
    const d = await this._getDiscovery();
    if (d) return d.token_endpoint;
    return `${this.config.ssoBaseUrl}/api/oauth/token`;
  }
  /** 获取 userinfo 端点 URL（服务器间调用：serverBaseUrl 直连优先，其次 Discovery，回退默认） */
  async _getUserinfoEndpoint() {
    if (this.config.serverBaseUrl) return `${this._serverBase}/api/oauth/userinfo`;
    const d = await this._getDiscovery();
    if (d) return d.userinfo_endpoint;
    return `${this.config.ssoBaseUrl}/api/oauth/userinfo`;
  }
  /**
   * 开放重定向防护：仅保存相对路径或与当前页面同源的 returnUrl，
   * 其余（如 https://evil.com）忽略并告警，防止回调后跳转到钓鱼站点。
   */
  _saveReturnUrlIfTrusted(returnUrl) {
    if (isTrustedReturnUrl(returnUrl, window.location.origin)) {
      saveReturnUrl(returnUrl, this.config.clientId);
    } else {
      console.warn(`[SSO SDK] returnUrl \u672A\u901A\u8FC7\u540C\u6E90\u6821\u9A8C\uFF0C\u5DF2\u5FFD\u7565: ${returnUrl}`);
    }
  }
  // ============================================
  // 公共 API
  // ============================================
  /**
   * 发起 SSO 登录
   *
   * 生成 PKCE code_verifier/code_challenge 和 state 参数，
   * 构建 authorize URL，通过 302 跳转到 SSO 登录页。
   *
   * @param returnUrl - 登录成功后的返回地址（可选，保存到 sessionStorage；
   *   仅允许相对路径或同源绝对 URL，否则忽略并告警）
   * @param options.prompt - OIDC prompt 参数。传 "none" 为静默探测：
   *   额外在存储中记录探测标记（该次请求的 state），回调无会话时
   *   handleCallback() 返回 null 而不抛错。
   *
   * ⚠️ 不要与 getLoginUrl() 混用：两者都会重新生成并覆盖 sessionStorage 中的
   * state / PKCE verifier，先调用的那次授权流程将因 state 不匹配而失败。
   * 同一次登录只使用其中一个入口。
   */
  async login(returnUrl, options = {}) {
    const verifier = generateCodeVerifier();
    const challenge = await generateCodeChallenge(verifier);
    const state = generateState();
    const nonce = generateState();
    savePkceVerifier(this.config.clientId, verifier);
    saveOAuthState(state, this.config.clientId);
    saveOAuthNonce(nonce, this.config.clientId);
    if (options.prompt === "none") {
      saveSilentProbe(state, this.config.clientId);
    } else {
      removeSilentProbe(this.config.clientId);
    }
    if (returnUrl) {
      this._saveReturnUrlIfTrusted(returnUrl);
    }
    const authorizeEndpoint = await this._getAuthorizeEndpoint();
    const params = new URLSearchParams();
    params.set("response_type", "code");
    params.set("client_id", this.config.clientId);
    params.set("redirect_uri", this.config.redirectUri);
    params.set("scope", this.config.scopes || "openid profile");
    params.set("state", state);
    params.set("nonce", nonce);
    params.set("code_challenge", challenge);
    params.set("code_challenge_method", "S256");
    if (options.prompt) {
      params.set("prompt", options.prompt);
    }
    window.location.href = `${authorizeEndpoint}?${params.toString()}`;
  }
  /**
   * 构建登录 URL（不跳转，返回 URL 字符串）
   *
   * 适用于需要手动处理跳转的场景。
   *
   * ⚠️ 不要与 login() 混用：两者都会重新生成并覆盖 sessionStorage 中的
   * state / PKCE verifier，先调用的那次授权流程将因 state 不匹配而失败。
   * 同一次登录只使用其中一个入口。
   */
  async getLoginUrl(returnUrl, options = {}) {
    const verifier = generateCodeVerifier();
    const challenge = await generateCodeChallenge(verifier);
    const state = generateState();
    const nonce = generateState();
    savePkceVerifier(this.config.clientId, verifier);
    saveOAuthState(state, this.config.clientId);
    saveOAuthNonce(nonce, this.config.clientId);
    if (options.prompt === "none") {
      saveSilentProbe(state, this.config.clientId);
    } else {
      removeSilentProbe(this.config.clientId);
    }
    if (returnUrl) this._saveReturnUrlIfTrusted(returnUrl);
    const authorizeEndpoint = await this._getAuthorizeEndpoint();
    const params = new URLSearchParams();
    params.set("response_type", "code");
    params.set("client_id", this.config.clientId);
    params.set("redirect_uri", this.config.redirectUri);
    params.set("scope", this.config.scopes || "openid profile");
    params.set("state", state);
    params.set("nonce", nonce);
    params.set("code_challenge", challenge);
    params.set("code_challenge_method", "S256");
    if (options.prompt) {
      params.set("prompt", options.prompt);
    }
    return `${authorizeEndpoint}?${params.toString()}`;
  }
  /**
   * 弹窗模式 SSO 登录
   *
   * 打开一个小窗口进行登录，认证完成后窗口自动关闭，
   * 主页面不丢失状态（适用于 SPA 中需要保持表单/浏览上下文的场景）。
   *
   * 流程：
   * 1. window.open() 打开授权 URL 到弹窗
   * 2. 用户在弹窗中完成登录
   * 3. 弹窗加载 CallbackPage 时检测到 window.opener，通过 postMessage 回传回调 URL
   * 4. 主页面收到消息后调用 handleCallback() 交换 token
   * 5. 弹窗自动关闭
   *
   * @param options - 弹窗配置
   * @param options.returnUrl - 登录成功后的返回地址
   * @param options.width - 弹窗宽度（默认 480）
   * @param options.height - 弹窗高度（默认 640）
   * @returns TokenData
   *
   * @example
   * ```typescript
   * const client = new SsoClient({ clientId: "xxx", redirectUri: "https://myapp.com/callback", ssoBaseUrl: "https://nihplod.cn" });
   * try {
   *   const tokenData = await client.loginPopup({ returnUrl: "/dashboard" });
   *   console.log("登录成功", tokenData);
   * } catch (err) {
   *   if (err instanceof SsoError && err.code === "popup_blocked") {
   *     // 弹窗被拦截，回退到同页重定向
   *     await client.login("/dashboard");
   *   }
   * }
   * ```
   */
  async loginPopup(options = {}) {
    const verifier = generateCodeVerifier();
    const challenge = await generateCodeChallenge(verifier);
    const state = generateState();
    const nonce = generateState();
    const popupNonce = generateState();
    savePkceVerifier(this.config.clientId, verifier);
    saveOAuthState(state, this.config.clientId);
    saveOAuthNonce(nonce, this.config.clientId);
    savePkceVerifier(`${this.config.clientId}_popup_nonce`, popupNonce);
    if (options.returnUrl) {
      this._saveReturnUrlIfTrusted(options.returnUrl);
    }
    const authorizeEndpoint = await this._getAuthorizeEndpoint();
    const params = new URLSearchParams();
    params.set("response_type", "code");
    params.set("client_id", this.config.clientId);
    params.set("redirect_uri", this.config.redirectUri);
    params.set("scope", this.config.scopes || "openid profile");
    params.set("state", state);
    params.set("nonce", nonce);
    params.set("code_challenge", challenge);
    params.set("code_challenge_method", "S256");
    params.set("popup_nonce", popupNonce);
    const width = options.width || 480;
    const height = options.height || 640;
    const left = Math.max(0, (window.screen.width - width) / 2);
    const top = Math.max(0, (window.screen.height - height) / 2);
    const popupFeatures = [
      `width=${width}`,
      `height=${height}`,
      `left=${Math.round(left)}`,
      `top=${Math.round(top)}`,
      "resizable=yes",
      "scrollbars=yes",
      "status=yes"
    ].join(",");
    const popup = window.open(
      `${authorizeEndpoint}?${params.toString()}`,
      "nihplod_sso_popup",
      popupFeatures
    );
    if (!popup) {
      removePkceVerifier(this.config.clientId);
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(`${this.config.clientId}_popup_nonce`);
      throw new SsoError("popup_blocked", "\u5F39\u7A97\u88AB\u6D4F\u89C8\u5668\u62E6\u622A\uFF0C\u8BF7\u5141\u8BB8\u5F39\u7A97\u540E\u91CD\u8BD5");
    }
    const redirectUriOrigin = new URL(this.config.redirectUri).origin;
    try {
      popup.focus();
      return await new Promise((resolve, reject) => {
        let completed = false;
        const handleMessage = (event) => {
          if (completed) return;
          if (event.origin !== redirectUriOrigin) return;
          if (event.source !== popup) return;
          if (!event.data || event.data.type !== "nihplod_sso_popup_callback") return;
          if (!event.data.callbackUrl) return;
          const savedNonce = getPkceVerifier(`${this.config.clientId}_popup_nonce`);
          if (!savedNonce || !timingSafeEqualString(event.data.nonce ?? "", savedNonce)) return;
          removePkceVerifier(`${this.config.clientId}_popup_nonce`);
          try {
            event.source?.postMessage(
              { type: "nihplod_sso_popup_ack", nonce: savedNonce },
              event.origin
            );
          } catch {
          }
          completed = true;
          cleanup();
          if (popup && !popup.closed) {
            popup.close();
          }
          this.handleCallback(event.data.callbackUrl).then((tokenData) => {
            if (tokenData === null) {
              reject(new SsoError("not_authenticated", "SSO \u4F1A\u8BDD\u4E0D\u5B58\u5728\uFF08\u9759\u9ED8\u63A2\u6D4B\u65E0\u4F1A\u8BDD\uFF09"));
              return;
            }
            resolve(tokenData);
          }).catch(reject);
        };
        const pollTimer = setInterval(() => {
          if (popup.closed) {
            if (!completed) {
              completed = true;
              cleanup();
              reject(new SsoError("popup_closed", "\u767B\u5F55\u7A97\u53E3\u5DF2\u5173\u95ED"));
            }
          }
        }, 500);
        const timeoutTimer = setTimeout(
          () => {
            if (completed) return;
            completed = true;
            cleanup();
            if (!popup.closed) popup.close();
            reject(new SsoError("popup_timeout", "\u767B\u5F55\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5"));
          },
          5 * 60 * 1e3
        );
        const cleanup = () => {
          clearInterval(pollTimer);
          clearTimeout(timeoutTimer);
          window.removeEventListener("message", handleMessage);
          removePkceVerifier(`${this.config.clientId}_popup_nonce`);
        };
        window.addEventListener("message", handleMessage);
      });
    } catch (err) {
      removePkceVerifier(this.config.clientId);
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(`${this.config.clientId}_popup_nonce`);
      throw err;
    }
  }
  /**
   * 处理 OAuth 回调
   *
   * 解析回调 URL，校验 state 参数，用授权码交换 token。
   * 成功后 token 自动保存到 token 存储（默认 sessionStorage，可通过 setTokenStorage 定制）。
   *
   * @param callbackUrl - 完整的回调 URL（window.location.href）
   * @returns TokenData；prompt=none 静默探测且无 SSO 会话时返回 null
   *   （IdP 回跳 login_required / consent_required / interaction_required
   *   且回调 state 与探测标记匹配），此时临时数据已清理，调用方按"未登录"处理即可
   */
  async handleCallback(callbackUrl) {
    const url = new URL(callbackUrl);
    const params = url.searchParams;
    const error = params.get("error");
    if (error) {
      const returnedErrorState = params.get("state");
      const probeState = getSilentProbe(this.config.clientId);
      const savedStateForProbe = getOAuthState(this.config.clientId);
      if (SILENT_PROBE_ERRORS.has(error) && probeState && savedStateForProbe && timingSafeEqualString(savedStateForProbe, returnedErrorState ?? "") && timingSafeEqualString(probeState, returnedErrorState ?? "")) {
        removeOAuthState(this.config.clientId);
        removeOAuthNonce(this.config.clientId);
        removePkceVerifier(this.config.clientId);
        removeSilentProbe(this.config.clientId);
        return null;
      }
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      const desc = params.get("error_description") || error;
      throw new SsoError(mapOAuthErrorToSsoCode(error), `\u6388\u6743\u5931\u8D25: ${desc}`);
    }
    const code = params.get("code");
    const returnedState = params.get("state");
    if (!code) {
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      throw new SsoError("token_request_failed", "\u56DE\u8C03 URL \u4E2D\u7F3A\u5C11 authorization code");
    }
    const savedState = getOAuthState(this.config.clientId);
    if (!savedState || !timingSafeEqualString(savedState, returnedState ?? "")) {
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      throw new SsoError("state_mismatch", "State \u53C2\u6570\u4E0D\u5339\u914D\uFF0C\u53EF\u80FD\u5B58\u5728 CSRF \u653B\u51FB");
    }
    const returnedIss = params.get("iss");
    if (returnedIss) {
      const discovery = await this._getDiscovery();
      const expectedIssuer = (discovery?.issuer || this.config.ssoBaseUrl).replace(/\/+$/, "");
      if (returnedIss.replace(/\/+$/, "") !== expectedIssuer) {
        removeOAuthState(this.config.clientId);
        removeOAuthNonce(this.config.clientId);
        removePkceVerifier(this.config.clientId);
        removeSilentProbe(this.config.clientId);
        throw new SsoError("issuer_mismatch", "\u6388\u6743\u54CD\u5E94 issuer \u4E0D\u5339\u914D\uFF0C\u53EF\u80FD\u5B58\u5728 IdP \u6DF7\u53E0\u653B\u51FB");
      }
    }
    const expectedNonce = getOAuthNonce(this.config.clientId) ?? void 0;
    const verifier = getPkceVerifier(this.config.clientId);
    if (!verifier) {
      throw new SsoError("pkce_required", "code_verifier \u4E0D\u5B58\u5728\uFF08\u53EF\u80FD\u5DF2\u8FC7\u671F\u6216\u6765\u81EA\u5176\u4ED6\u6807\u7B7E\u9875\uFF09");
    }
    const tokenEndpoint = await this._getTokenEndpoint();
    const body = new URLSearchParams();
    body.set("grant_type", "authorization_code");
    body.set("code", code);
    body.set("code_verifier", verifier);
    body.set("client_id", this.config.clientId);
    body.set("redirect_uri", this.config.redirectUri);
    if (this.config.clientSecret) {
      body.set("client_secret", this.config.clientSecret);
    }
    let res;
    try {
      res = await fetchWithTimeout(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString()
      });
    } catch (err) {
      throw new SsoError("network_error", "\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25", err);
    }
    if (!res.ok) {
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      let errData = {};
      try {
        errData = await res.json();
      } catch {
      }
      const serverError = errData.error || "";
      throw new SsoError(
        mapOAuthErrorToSsoCode(serverError),
        errData.error_description || `Token \u8BF7\u6C42\u5931\u8D25: HTTP ${res.status}`
      );
    }
    const data = await res.json();
    assertValidTokenResponse(data, true);
    const requestedScopes = (this.config.scopes || "openid profile").split(" ").filter(Boolean);
    if (requestedScopes.includes("openid") && !data.id_token) {
      removeOAuthState(this.config.clientId);
      removeOAuthNonce(this.config.clientId);
      removePkceVerifier(this.config.clientId);
      removeSilentProbe(this.config.clientId);
      removeTokenData(this.config.clientId);
      throw new SsoError("id_token_invalid", "Token \u54CD\u5E94\u7F3A\u5C11 id_token\uFF08scope \u542B openid \u65F6\u5FC5\u9700\uFF09");
    }
    if (data.id_token) {
      try {
        await validateIdToken(
          data.id_token,
          data.access_token,
          this.config.ssoBaseUrl,
          this.config.clientId,
          { expectedNonce }
        );
      } catch (err) {
        removeTokenData(this.config.clientId);
        throw err;
      }
    }
    removeOAuthState(this.config.clientId);
    removeOAuthNonce(this.config.clientId);
    removePkceVerifier(this.config.clientId);
    removeSilentProbe(this.config.clientId);
    const now = Date.now();
    const tokenData = {
      access_token: data.access_token,
      token_type: data.token_type,
      expires_in: data.expires_in,
      refresh_token: data.refresh_token,
      id_token: data.id_token,
      issued_at: now,
      expires_at: now + data.expires_in * 1e3
    };
    saveTokenData(tokenData, this.config.clientId);
    this.debugLog("handleCallback: token \u4EA4\u6362\u6210\u529F", { clientId: this.config.clientId });
    return tokenData;
  }
  /**
   * 刷新 Access Token
   *
   * 使用 refresh_token 换取新的 access_token。
   * 采用互斥锁防止并发刷新。
   * 支持 Refresh Token 原子轮换。
   */
  async refreshToken() {
    if (this._refreshLock) return this._refreshLock;
    this._refreshLock = this._doRefreshToken();
    try {
      return await this._refreshLock;
    } finally {
      this._refreshLock = null;
    }
  }
  async _doRefreshToken() {
    const current = getTokenData(this.config.clientId);
    if (!current?.refresh_token) {
      throw new SsoError("no_refresh_token", "\u6CA1\u6709\u53EF\u7528\u7684 refresh_token");
    }
    const tokenEndpoint = await this._getTokenEndpoint();
    const body = new URLSearchParams();
    body.set("grant_type", "refresh_token");
    body.set("refresh_token", current.refresh_token);
    body.set("client_id", this.config.clientId);
    if (this.config.clientSecret) {
      body.set("client_secret", this.config.clientSecret);
    }
    let res = null;
    let lastErr;
    try {
      res = await fetchWithTimeout(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString()
      });
    } catch (err) {
      lastErr = err;
    }
    if (lastErr || !res) {
      throw new SsoError("network_error", "\u5237\u65B0 Token \u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25", lastErr);
    }
    if (!res.ok) {
      let errData = {};
      try {
        errData = await res.json();
      } catch {
      }
      const errorCode = errData.error || "";
      if (errorCode === "invalid_grant") {
        removeTokenData(this.config.clientId);
      }
      this.debugLog("refreshToken: \u5237\u65B0\u5931\u8D25", { status: res.status, error: errorCode });
      if (!errorCode && res.status === 401) {
        throw new SsoError("sso_server_error", "\u5237\u65B0 Token \u5931\u8D25\uFF08\u7F51\u5173\u5F02\u5E38\uFF09\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
      throw new SsoError(
        mapOAuthErrorToSsoCode(errorCode, "refresh"),
        errData.error_description || `\u5237\u65B0 Token \u5931\u8D25: HTTP ${res.status}`
      );
    }
    const data = await res.json();
    assertValidTokenResponse(data, false);
    if (data.id_token) {
      try {
        await validateIdToken(
          data.id_token,
          data.access_token,
          this.config.ssoBaseUrl,
          this.config.clientId
        );
      } catch (err) {
        removeTokenData(this.config.clientId);
        throw err;
      }
    }
    const now = Date.now();
    const tokenData = {
      access_token: data.access_token,
      token_type: data.token_type,
      expires_in: data.expires_in,
      // RFC 6749 §6：刷新响应可省略 refresh_token，此时沿用旧值
      refresh_token: data.refresh_token || current.refresh_token,
      id_token: data.id_token,
      issued_at: now,
      expires_at: now + data.expires_in * 1e3
    };
    saveTokenData(tokenData, this.config.clientId);
    return tokenData;
  }
  /**
   * 获取用户信息
   *
   * 若 access_token 已过期则自动刷新后再请求。
   */
  async getUserInfo() {
    let tokenData = getTokenData(this.config.clientId);
    if (!tokenData) {
      throw new SsoError("not_authenticated", "\u672A\u767B\u5F55");
    }
    if (Date.now() >= tokenData.expires_at - EXPIRY_SKEW_MS) {
      tokenData = await this.refreshToken();
    }
    const userinfoEndpoint = await this._getUserinfoEndpoint();
    let res;
    try {
      res = await fetchWithTimeout(userinfoEndpoint, {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`
        }
      });
    } catch (err) {
      throw new SsoError("network_error", "\u83B7\u53D6\u7528\u6237\u4FE1\u606F\u7F51\u7EDC\u8BF7\u6C42\u5931\u8D25", err);
    }
    if (!res.ok) {
      if (res.status === 401) {
        removeTokenData(this.config.clientId);
        throw new SsoError("not_authenticated", "Token \u5DF2\u5931\u6548");
      }
      throw new SsoError("userinfo_failed", `\u83B7\u53D6\u7528\u6237\u4FE1\u606F\u5931\u8D25: HTTP ${res.status}`);
    }
    return await res.json();
  }
  /**
   * 获取当前 access_token
   *
   * 若已过期则自动刷新。用于子项目自行发起 API 请求时获取 Bearer token。
   * 若无 token 返回 null；若刷新失败则抛出错误（与 getUserInfo 行为一致）。
   */
  async getAccessToken() {
    let tokenData = getTokenData(this.config.clientId);
    if (!tokenData) return null;
    if (Date.now() >= tokenData.expires_at - EXPIRY_SKEW_MS) {
      tokenData = await this.refreshToken();
    }
    return tokenData.access_token;
  }
  /**
   * 检查是否已认证（不发起网络请求）
   *
   * 仅检查本地是否存在未过期的 access_token。
   * 故意不做 EXPIRY_SKEW_MS 提前量：这是同步的 UI 提示判定（是否显示"已登录"），
   * 提前 10s 翻转 false 会让调用方在 token 仍有效时误显示未登录；真正发请求的
   * getAccessToken/getUserInfo 已带提前量。
   */
  isAuthenticated() {
    const tokenData = getTokenData(this.config.clientId);
    if (!tokenData) return false;
    return Date.now() < tokenData.expires_at;
  }
  /**
   * 登出
   *
   * 清除本地所有 token 和临时数据，并尝试撤销服务端 refresh_token。
   * @param redirectToSso - 是否重定向到 SSO 登出页（默认 false）。
   *   为 true 时携带 state 参数（已保存到 sessionStorage），
   *   回跳页面应调用 validateLogoutState() 校验防登出 CSRF。
   */
  async logout(redirectToSso = false) {
    const tokenData = getTokenData(this.config.clientId);
    const idTokenHint = tokenData?.id_token;
    const refreshTokens = [
      .../* @__PURE__ */ new Set([
        ...getPendingRevocationTokens(this.config.clientId),
        ...tokenData?.refresh_token ? [tokenData.refresh_token] : []
      ])
    ];
    const failedTokens = [];
    clearAllSsoData(this.config.clientId);
    this.debugLog("logout: \u672C\u5730\u6570\u636E\u5DF2\u6E05\u9664", {
      clientId: this.config.clientId,
      redirectToSso
    });
    for (const refreshToken of refreshTokens) {
      let revoked = false;
      try {
        const discovery = this.config.serverBaseUrl ? null : await this._getDiscovery();
        const revokeUrl = this.config.serverBaseUrl ? `${this._serverBase}/api/oauth/revoke` : discovery?.revocation_endpoint || `${this.config.ssoBaseUrl}/api/oauth/revoke`;
        const revokeBody = new URLSearchParams({
          token: refreshToken,
          token_type_hint: "refresh_token",
          client_id: this.config.clientId
        });
        if (this.config.clientSecret) {
          revokeBody.set("client_secret", this.config.clientSecret);
        }
        const doRevoke = () => fetchWithTimeout(
          revokeUrl,
          {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: revokeBody.toString()
          },
          REVOKE_TIMEOUT_MS
        );
        let res = await doRevoke();
        if (!res.ok && (res.status >= 500 || res.status === 429)) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          res = await doRevoke();
        }
        revoked = res.ok;
        if (!revoked) {
          this.debugLog("logout: \u670D\u52A1\u7AEF\u64A4\u9500 refresh_token \u5931\u8D25", { status: res.status });
        }
      } catch {
        revoked = false;
      }
      if (!revoked) failedTokens.push(refreshToken);
    }
    savePendingRevocationTokens(this.config.clientId, failedTokens);
    const revocationFailed = failedTokens.length > 0;
    if (redirectToSso) {
      const discovery = await this._getDiscovery();
      const endSessionEndpoint = discovery?.end_session_endpoint || `${this.config.ssoBaseUrl}/api/oauth/end-session`;
      const logoutUrl = new URL(endSessionEndpoint);
      logoutUrl.searchParams.set("client_id", this.config.clientId);
      const postLogoutUri = this.config.postLogoutRedirectUri || this.config.redirectUri;
      if (postLogoutUri) {
        logoutUrl.searchParams.set("post_logout_redirect_uri", postLogoutUri);
      }
      if (idTokenHint) {
        logoutUrl.searchParams.set("id_token_hint", idTokenHint);
      }
      const state = generateState();
      saveLogoutState(state, this.config.clientId);
      logoutUrl.searchParams.set("state", state);
      if (revocationFailed) {
        console.warn("[SSO SDK] \u672C\u7AD9 refresh_token \u64A4\u9500\u672A\u786E\u8BA4\uFF1B\u4ECD\u7EE7\u7EED\u6267\u884C SSO \u5168\u5C40\u767B\u51FA");
      }
      window.location.href = logoutUrl.toString();
      return;
    }
    if (revocationFailed) {
      throw new SsoError(
        "revocation_failed",
        "\u672C\u7AD9\u767B\u5F55\u6570\u636E\u5DF2\u6E05\u9664\uFF0C\u4F46\u670D\u52A1\u7AEF\u51ED\u8BC1\u64A4\u9500\u672A\u786E\u8BA4\uFF0C\u8BF7\u91CD\u8BD5\u6216\u8054\u7CFB\u7BA1\u7406\u5458"
      );
    }
  }
  /**
   * 校验 RP-Initiated Logout 回跳的 state 参数（登出 CSRF 防护）
   *
   * 在 post_logout_redirect_uri 指向的页面加载时调用；
   * 仅在 URL 携带 state 且与 logout(redirectToSso=true) 保存的值一致时返回 true，
   * 校验后清除已保存的 logout state（一次性）。
   *
   * @param url - 当前页面完整 URL（window.location.href）
   *
   * @example
   * ```typescript
   * if (sso.validateLogoutState(window.location.href)) {
   *   // 来自 SSO 登出的可信回跳
   * }
   * ```
   */
  validateLogoutState(url) {
    const returnedState = new URL(url).searchParams.get("state");
    if (!returnedState) return false;
    const savedState = getLogoutState(this.config.clientId);
    if (!savedState) return false;
    if (!timingSafeEqualString(savedState, returnedState)) return false;
    removeLogoutState(this.config.clientId);
    return true;
  }
  /**
   * 获取 OIDC Discovery 文档
   *
   * 用于调试和获取 SSO 中心完整配置。
   * 可能返回 null（当 Discovery 端点不可达且无缓存时）。
   */
  async getDiscovery() {
    return this._getDiscovery();
  }
};
/** Discovery 文档缓存 TTL（5 分钟） */
_SsoClient.DISCOVERY_TTL_MS = 5 * 60 * 1e3;
/** Discovery fetch 超时（10 秒） */
_SsoClient.DISCOVERY_TIMEOUT_MS = 1e4;
var SsoClient = _SsoClient;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OAuthError,
  SsoClient,
  SsoError,
  clearAllSsoData,
  clearVerifiersForClients,
  createSecureStorage,
  generateCodeChallenge,
  generateCodeVerifier,
  generateState,
  getLogoutState,
  getOAuthState,
  getPkceVerifier,
  getReturnUrl,
  getTokenData,
  getTokenStorage,
  isTrustedReturnUrl,
  mapOAuthErrorToSsoCode,
  removeLogoutState,
  removeOAuthState,
  removePkceVerifier,
  removeReturnUrl,
  removeTokenData,
  saveLogoutState,
  saveOAuthState,
  savePkceVerifier,
  saveReturnUrl,
  saveTokenData,
  setTokenStorage,
  timingSafeEqualString
});
//# sourceMappingURL=index.js.map