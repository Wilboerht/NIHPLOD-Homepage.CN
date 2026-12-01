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
var index_exports = {};
__export(index_exports, {
  createLogoutTokenVerifier: () => createLogoutTokenVerifier,
  createTokenVerifier: () => createTokenVerifier,
  ssoMiddleware: () => ssoMiddleware
});
module.exports = __toCommonJS(index_exports);
var import_jose = require("jose");
var import_lru_cache = require("lru-cache");
function createIntrospectCache(ttlMs) {
  return new import_lru_cache.LRUCache({
    max: 1e4,
    ttl: ttlMs
  });
}
var processedLogoutJtis = new import_lru_cache.LRUCache({
  max: 1e4,
  ttl: 10 * 60 * 1e3
});
var LEGACY_LOGOUT_SECRET_FALLBACK_WARNING = "[sso-verify] \u6B63\u5728\u4F7F\u7528 accessTokenSecret \u9A8C\u8BC1 HS256 logout_token\uFF08\u5E9F\u5F03\u8DEF\u5F84\uFF09\uFF1A\u5171\u4EAB access secret \u7684\u670D\u52A1\u53EF\u4F2A\u9020\u4EFB\u610F\u7528\u6237\u767B\u51FA\u3002\u8BF7\u6539\u7528 logoutTokenSecret\uFF0C\u6216\u914D\u7F6E logoutTokenPublicKey/jwksUri \u8D70 RS256\u3002";
var warnedInsecureEndpoints = /* @__PURE__ */ new Set();
function createTokenVerifier(options) {
  const {
    audience,
    issuer = "https://nihplod.cn",
    introspectionEndpoint,
    clientId,
    clientSecret,
    accessTokenSecret,
    accessTokenPublicKey,
    jwksUri,
    logoutTokenSecret,
    logoutTokenPublicKey,
    allowLegacyAccessTokenSecretFallback = false,
    introspectCacheTtl = 30 * 1e3,
    introspectTimeoutMs = 10 * 1e3,
    introspectNegativeCacheTtl = 5 * 1e3,
    introspectRetries = 1,
    clockToleranceSeconds = 60,
    logoutJtiStore,
    strictAudience = true,
    verificationMode = "auto",
    allowM2mTokens = false
  } = options;
  let warnedLegacyLogoutSecret = false;
  if (allowLegacyAccessTokenSecretFallback && accessTokenSecret && !logoutTokenSecret) {
    console.warn(LEGACY_LOGOUT_SECRET_FALLBACK_WARNING);
  }
  const assertHttpsEndpoint = (value, name) => {
    if (!value) return;
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`[sso-verify] ${name} \u4E0D\u662F\u5408\u6CD5 URL: ${value}`);
    }
    if (url.protocol === "https:") return;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
    if (url.protocol === "http:" && isLoopback) return;
    if (process.env.NODE_ENV !== "production") {
      if (url.protocol === "http:" && !warnedInsecureEndpoints.has(name)) {
        warnedInsecureEndpoints.add(name);
        console.warn(
          `[sso-verify] ${name} \u4F7F\u7528\u975E\u52A0\u5BC6\u7684 http:// \u4E14\u975E loopback \u5730\u5740\uFF1B\u751F\u4EA7\u73AF\u5883\uFF08NODE_ENV=production\uFF09\u5C06\u76F4\u63A5\u629B\u9519`
        );
      }
      return;
    }
    throw new Error(
      `[sso-verify] \u751F\u4EA7\u73AF\u5883 ${name} \u5FC5\u987B\u4E3A https://\uFF08\u5F53\u524D ${url.protocol}//${url.host}\uFF09\uFF0C\u907F\u514D\u51ED\u8BC1/\u4EE4\u724C\u7ECF\u660E\u6587\u4F20\u8F93`
    );
  };
  assertHttpsEndpoint(introspectionEndpoint, "introspectionEndpoint");
  assertHttpsEndpoint(jwksUri, "jwksUri");
  const introspectCache = createIntrospectCache(introspectCacheTtl);
  let _jwksKeySet = null;
  function getJwksKeySet() {
    if (!jwksUri) return null;
    if (!_jwksKeySet) {
      _jwksKeySet = (0, import_jose.createRemoteJWKSet)(new URL(jwksUri), {
        cacheMaxAge: 60 * 60 * 1e3
        // 1 小时缓存
      });
    }
    return _jwksKeySet;
  }
  let _rs256PublicKey = null;
  let _rs256KeyInitialized = false;
  async function getRS256PublicKey() {
    if (!_rs256KeyInitialized) {
      _rs256KeyInitialized = true;
      if (!accessTokenPublicKey) {
        _rs256PublicKey = null;
      } else {
        try {
          _rs256PublicKey = await (0, import_jose.importSPKI)(accessTokenPublicKey, "RS256");
        } catch {
          _rs256PublicKey = null;
        }
      }
    }
    return _rs256PublicKey;
  }
  let _logoutRs256PublicKey = null;
  let _logoutRs256KeyInitialized = false;
  async function getLogoutRS256PublicKey() {
    if (!_logoutRs256KeyInitialized) {
      _logoutRs256KeyInitialized = true;
      if (!logoutTokenPublicKey) {
        _logoutRs256PublicKey = null;
      } else {
        try {
          _logoutRs256PublicKey = await (0, import_jose.importSPKI)(logoutTokenPublicKey, "RS256");
        } catch {
          _logoutRs256PublicKey = null;
        }
      }
    }
    return _logoutRs256PublicKey;
  }
  function matchesAudience(data) {
    const aud = data.aud;
    if (typeof aud === "string") return aud === audience;
    if (Array.isArray(aud)) return aud.includes(audience);
    if (typeof data.client_id === "string") return data.client_id === audience;
    return !strictAudience;
  }
  const inflightIntrospects = /* @__PURE__ */ new Map();
  async function introspect(token) {
    if (!introspectionEndpoint || !clientId) {
      return null;
    }
    const cached = introspectCache.get(token);
    if (cached) {
      return { active: cached.active, ...cached.payload || {} };
    }
    const inflight = inflightIntrospects.get(token);
    if (inflight) {
      return inflight;
    }
    const promise = doIntrospect(token).finally(() => {
      inflightIntrospects.delete(token);
    });
    inflightIntrospects.set(token, promise);
    return promise;
  }
  async function doIntrospect(token) {
    const params = new URLSearchParams({ token, client_id: clientId });
    if (clientSecret) {
      params.set("client_secret", clientSecret);
    }
    let data = null;
    for (let attempt = 0; ; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
      }
      let response;
      try {
        response = await fetch(introspectionEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: params,
          redirect: "error",
          signal: AbortSignal.timeout(introspectTimeoutMs)
        });
      } catch {
        if (attempt < introspectRetries) continue;
        return null;
      }
      if (!response.ok) {
        if ((response.status >= 500 || response.status === 429) && attempt < introspectRetries) {
          continue;
        }
        return null;
      }
      try {
        data = await response.json();
      } catch {
        if (attempt < introspectRetries) continue;
        return null;
      }
      break;
    }
    if (!data) return null;
    if (data.active !== true) {
      if (introspectNegativeCacheTtl > 0) {
        introspectCache.set(
          token,
          { active: false, payload: null },
          {
            ttl: introspectNegativeCacheTtl
          }
        );
      }
      return { active: false };
    }
    if (!matchesAudience(data)) {
      if (introspectNegativeCacheTtl > 0) {
        introspectCache.set(
          token,
          { active: false, payload: null },
          {
            ttl: introspectNegativeCacheTtl
          }
        );
      }
      return { active: false };
    }
    let payload = null;
    if (data.sub) {
      payload = {
        sub: data.sub,
        aud: audience,
        iss: issuer,
        client_id: data.client_id,
        scope: data.scope,
        exp: data.exp,
        ...data.client_type ? { client_type: data.client_type } : {},
        ...data.sid ? { sid: data.sid } : {},
        ...typeof data.auth_time === "number" ? { auth_time: data.auth_time } : {},
        ...data.cnf ? { cnf: data.cnf } : {},
        ...data.token_type === "Bearer" || data.token_type === "DPoP" ? { token_type: data.token_type } : {}
      };
    }
    let ttl = introspectCacheTtl;
    if (typeof data.exp === "number") {
      ttl = Math.min(ttl, data.exp * 1e3 - Date.now());
    }
    if (ttl > 0) {
      introspectCache.set(token, { active: true, payload }, { ttl });
    }
    return data;
  }
  function normalizeLocalPayload(payload) {
    const p = payload;
    if (!p.sub && typeof p.id === "string" && p.id) {
      p.sub = p.id;
    }
    return p.sub ? p : null;
  }
  async function verifyLocally(token) {
    if (!accessTokenSecret) return null;
    try {
      const secret = new TextEncoder().encode(accessTokenSecret);
      const { payload } = await (0, import_jose.jwtVerify)(token, secret, {
        issuer,
        audience,
        algorithms: ["HS256"],
        requiredClaims: ["exp"],
        clockTolerance: clockToleranceSeconds
      });
      if (payload.type !== "access_token") {
        return null;
      }
      return normalizeLocalPayload(payload);
    } catch {
      return null;
    }
  }
  async function verifyWithRS256(token) {
    const hasPublicKey = Boolean(accessTokenPublicKey);
    const hasJwks = Boolean(jwksUri);
    if (!hasPublicKey && !hasJwks) return null;
    try {
      const directKey = await getRS256PublicKey();
      if (directKey) {
        try {
          const { payload } = await (0, import_jose.jwtVerify)(token, directKey, {
            issuer,
            audience,
            algorithms: ["RS256"],
            requiredClaims: ["exp"],
            clockTolerance: clockToleranceSeconds
          });
          if (payload.type !== "access_token") return null;
          return normalizeLocalPayload(payload);
        } catch {
        }
      }
      const jwks = getJwksKeySet();
      if (jwks) {
        const { payload } = await (0, import_jose.jwtVerify)(token, jwks, {
          issuer,
          audience,
          algorithms: ["RS256"],
          requiredClaims: ["exp"],
          clockTolerance: clockToleranceSeconds
        });
        if (payload.type !== "access_token") return null;
        return normalizeLocalPayload(payload);
      }
      return null;
    } catch {
      return null;
    }
  }
  const hasIntrospection = Boolean(introspectionEndpoint && clientId);
  const rejectM2mPayload = (payload) => {
    if (!payload || allowM2mTokens) return payload;
    const isM2m = payload.client_type === "m2m" || payload.sub.startsWith("client:");
    return isM2m ? null : payload;
  };
  const verifyLocallyBoth = async (rawToken) => {
    if (accessTokenSecret) {
      const local = await verifyLocally(rawToken);
      if (local) return local;
    }
    return verifyWithRS256(rawToken);
  };
  const verifyViaIntrospection = async (rawToken) => {
    const result = await introspect(rawToken);
    if (result?.active !== true || !result.sub) return null;
    return {
      sub: result.sub,
      aud: audience,
      iss: issuer,
      client_id: result.client_id,
      scope: result.scope,
      exp: result.exp,
      ...result.client_type ? { client_type: result.client_type } : {},
      ...result.sid ? { sid: result.sid } : {},
      ...typeof result.auth_time === "number" ? { auth_time: result.auth_time } : {},
      ...result.cnf ? { cnf: result.cnf } : {},
      ...result.token_type ? { token_type: result.token_type } : {}
    };
  };
  return {
    /**
     * 验证 Access Token
     *
     * 模式由 verificationMode 控制（默认 "auto"）：
     * - auto：配置了 Introspection 时优先 Introspection（实时感知撤销）；否则本地验签。
     * - introspection：强制 Introspection（缺少端点或 clientId 时抛配置错误）。
     * - local：仅本地验签（不感知撤销）。
     * - hybrid：本地优先，失败后 Introspection（旧版行为）。
     *
     * @returns token payload 或者 null（验证失败）
     */
    async verify(rawToken) {
      const runLocal = async () => rejectM2mPayload(await verifyLocallyBoth(rawToken));
      const runIntrospection = async () => rejectM2mPayload(await verifyViaIntrospection(rawToken));
      if (verificationMode === "local") {
        return await runLocal();
      }
      if (verificationMode === "introspection") {
        if (!hasIntrospection) {
          throw new Error(
            "[sso-verify] verificationMode=introspection \u5FC5\u987B\u914D\u7F6E introspectionEndpoint \u4E0E clientId"
          );
        }
        return await runIntrospection();
      }
      if (verificationMode === "hybrid") {
        const local = await runLocal();
        if (local) return local;
        return hasIntrospection ? await runIntrospection() : null;
      }
      return hasIntrospection ? await runIntrospection() : await runLocal();
    },
    /**
     * 直接调用 Introspection 端点
     */
    introspect,
    /**
     * 清除指定 token 的 Introspection 缓存
     */
    invalidateCache(token) {
      introspectCache.delete(token);
    },
    /**
     * 验证 Logout Token（Back-Channel Logout）
     *
     * 用于子项目接收主站 backchannel logout 通知时验证 logout_token。
     * 验证要求（OIDC Back-Channel Logout 1.0）：
     * 1. type === "logout_token"
     * 2. iss 匹配配置的 issuer
     * 3. aud 包含当前 client_id
     * 4. exp 存在（规范要求）
     * 5. events 包含 backchannel-logout 事件，且事件值为对象
     * 6. sub 或 sid 至少其一（§2.4，否则无法定位要终止的会话）
     *
     * @returns LogoutTokenPayload 或 null（验证失败）
     */
    async verifyLogoutToken(token) {
      const validateLogoutPayload = async (payload) => {
        if (payload.type !== "logout_token") {
          return null;
        }
        if (typeof payload.exp !== "number") {
          return null;
        }
        if (typeof payload.iat !== "number") {
          return null;
        }
        if (payload.nonce !== void 0) {
          return null;
        }
        const events = payload.events;
        const logoutEvent = events?.["http://schemas.openid.net/event/backchannel-logout"];
        if (!logoutEvent || typeof logoutEvent !== "object" || Array.isArray(logoutEvent)) {
          return null;
        }
        const jti = payload.jti;
        if (!jti || typeof jti !== "string") {
          return null;
        }
        const sub = payload.sub;
        const sid = payload.sid;
        const hasSub = typeof sub === "string" && sub.length > 0;
        const hasSid = typeof sid === "string" && sid.length > 0;
        if (!hasSub && !hasSid) {
          return null;
        }
        const iss = payload.iss || issuer;
        const jtiKey = `${iss}:${jti}`;
        if (logoutJtiStore) {
          if (typeof logoutJtiStore.addIfAbsent === "function") {
            const firstUse = await logoutJtiStore.addIfAbsent(jtiKey, 10 * 60);
            if (!firstUse) return null;
          } else {
            if (await logoutJtiStore.has(jtiKey)) {
              return null;
            }
            await logoutJtiStore.add(jtiKey, 10 * 60);
          }
        } else {
          if (processedLogoutJtis.has(jtiKey)) {
            return null;
          }
          processedLogoutJtis.set(jtiKey, Date.now());
        }
        return payload;
      };
      let alg;
      try {
        alg = (0, import_jose.decodeProtectedHeader)(token).alg;
      } catch {
        return null;
      }
      if (alg === "RS256") {
        const directKey = await getLogoutRS256PublicKey();
        if (directKey) {
          try {
            const { payload } = await (0, import_jose.jwtVerify)(token, directKey, {
              issuer,
              audience,
              algorithms: ["RS256"],
              requiredClaims: ["exp"],
              clockTolerance: clockToleranceSeconds
            });
            return await validateLogoutPayload(payload);
          } catch {
          }
        }
        let jwks = null;
        try {
          jwks = getJwksKeySet();
        } catch {
          return null;
        }
        if (jwks) {
          try {
            const { payload } = await (0, import_jose.jwtVerify)(token, jwks, {
              issuer,
              audience,
              algorithms: ["RS256"],
              requiredClaims: ["exp"],
              clockTolerance: clockToleranceSeconds
            });
            return await validateLogoutPayload(payload);
          } catch {
            return null;
          }
        }
        return null;
      }
      if (alg === "HS256") {
        const secret = logoutTokenSecret || (allowLegacyAccessTokenSecretFallback ? accessTokenSecret : void 0);
        if (!secret) return null;
        if (!logoutTokenSecret && allowLegacyAccessTokenSecretFallback) {
          if (!warnedLegacyLogoutSecret) {
            warnedLegacyLogoutSecret = true;
            console.warn(LEGACY_LOGOUT_SECRET_FALLBACK_WARNING);
          }
        }
        try {
          const key = new TextEncoder().encode(secret);
          const { payload } = await (0, import_jose.jwtVerify)(token, key, {
            issuer,
            audience,
            algorithms: ["HS256"],
            requiredClaims: ["exp"],
            clockTolerance: clockToleranceSeconds
          });
          return await validateLogoutPayload(payload);
        } catch {
          return null;
        }
      }
      return null;
    }
  };
}
function ssoMiddleware(options) {
  const verifier = createTokenVerifier(options);
  return async (req, res, next) => {
    const authHeader = req.headers?.authorization || req.headers?.Authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!token) {
      if (res.status) {
        res.status(401).json({ error: "Unauthorized", message: "\u8BF7\u63D0\u4F9B Bearer token" });
        return;
      }
      next(new Error("Unauthorized: \u8BF7\u63D0\u4F9B Bearer token"));
      return;
    }
    const payload = await verifier.verify(token);
    if (!payload) {
      if (res.status) {
        res.status(401).json({ error: "Unauthorized", message: "Token \u65E0\u6548\u6216\u5DF2\u8FC7\u671F" });
        return;
      }
      next(new Error("Unauthorized: Token \u65E0\u6548\u6216\u5DF2\u8FC7\u671F"));
      return;
    }
    req.user = payload;
    next();
  };
}
function createLogoutTokenVerifier(options) {
  const verifier = createTokenVerifier(options);
  return {
    /**
     * 验证 logout_token
     */
    async verify(token) {
      return verifier.verifyLogoutToken(token);
    }
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  createLogoutTokenVerifier,
  createTokenVerifier,
  ssoMiddleware
});
//# sourceMappingURL=index.js.map