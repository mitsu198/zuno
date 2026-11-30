import bcrypt from "bcryptjs";

export { ZunoRealtimeRoom };

const safeUser = row => ({ id: row.id, username: row.username, avatar: row.avatar || null, status: row.status || "online" });
const toBase64Url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const fromBase64Url = value => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4)), c => c.charCodeAt(0));

async function hmacKey(secret) {
  if (!secret || secret.length < 32) throw new Error("JWT_SECRET must be configured with at least 32 characters");
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function signToken(payload, secret) {
  const header = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify({ ...payload, iat: Math.floor(Date.now()/1000), exp: Math.floor(Date.now()/1000)+30*24*60*60 })));
  const data = header + "." + body;
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(data));
  return data + "." + toBase64Url(signature);
}
async function authenticate(request, env) {
  try {
    const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const [header, body, signature] = token.split(".");
    if (!header || !body || !signature) return null;
    const valid = await crypto.subtle.verify("HMAC", await hmacKey(env.JWT_SECRET), fromBase64Url(signature), new TextEncoder().encode(header + "." + body));
    if (!valid) return null;
    const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
    if (!payload.exp || payload.exp <= Date.now()/1000) return null;
    return payload;
  } catch { return null; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      try {
        const row = await env.DB.prepare("SELECT COUNT(*) AS tables_count FROM sqlite_master WHERE type='table'").first();
        return Response.json({ ok: true, app: "ZUNO", platform: "cloudflare-workers", database: "connected", tables: row?.tables_count ?? 0 });
      } catch {
        return Response.json({ ok: false, app: "ZUNO", database: "error" }, { status: 503 });
      }
    }

    if (url.pathname === "/api/auth/register" && request.method === "POST") {
      try {
        const body = await request.json();
        const username = String(body.username || "").trim();
        const password = String(body.password || "");
        if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) return Response.json({ error: "Ник: 3–24 символа, латиница, цифры и _" }, { status: 400 });
        if (password.length < 8 || password.length > 128) return Response.json({ error: "Пароль должен быть от 8 до 128 символов" }, { status: 400 });
        const passwordHash = await bcrypt.hash(password, 12);
        const row = await env.DB.prepare("INSERT INTO users(username,password_hash,email_verified) VALUES(?,?,1) RETURNING id,username,avatar,status").bind(username,passwordHash).first();
        const user = safeUser(row);
        return Response.json({ token: await signToken(user, env.JWT_SECRET), user }, { status: 201 });
      } catch (error) {
        if (String(error).includes("UNIQUE")) return Response.json({ error: "Этот ник уже занят. Выбери другой." }, { status: 409 });
        return Response.json({ error: "Не удалось создать аккаунт" }, { status: 503 });
      }
    }

    if (url.pathname === "/api/auth/login" && request.method === "POST") {
      try {
        const body = await request.json();
        const username = String(body.username || body.login || "").trim().toLowerCase();
        const password = String(body.password || "");
        if (!username || !password) return Response.json({ error: "Введи ник и пароль" }, { status: 400 });
        const row = await env.DB.prepare("SELECT id,username,avatar,status,password_hash FROM users WHERE lower(username)=?").bind(username).first();
        if (!row || !(await bcrypt.compare(password,row.password_hash))) return Response.json({ error: "Неверный ник или пароль" }, { status: 401 });
        const user = safeUser(row);
        return Response.json({ token: await signToken(user, env.JWT_SECRET), user });
      } catch {
        return Response.json({ error: "База данных недоступна" }, { status: 503 });
      }
    }

    if (url.pathname === "/api/me" && request.method === "GET") {
      const user = await authenticate(request, env);
      if (!user) return Response.json({ error: "Нужно войти в аккаунт" }, { status: 401 });
      const row = await env.DB.prepare("SELECT id,username,avatar,status,bio,custom_status,banner,preferences FROM users WHERE id=?").bind(user.id).first();
      if (!row) return Response.json({ error: "Аккаунт не найден" }, { status: 404 });
      let preferences = {};
      try { preferences = JSON.parse(row.preferences || "{}"); } catch {}
      return Response.json({ user: { ...safeUser(row), bio: row.bio, custom_status: row.custom_status, banner: row.banner }, preferences });
    }

    if (url.pathname.startsWith("/realtime/")) {
      const room = url.pathname.slice("/realtime/".length);
      if (!room || room.length > 120) return new Response("Invalid room", { status: 400 });
      return env.REALTIME.get(env.REALTIME.idFromName(room)).fetch(request);
    }

    if (url.pathname.startsWith("/api/")) {
      return Response.json({ error: "Этот раздел ещё переносится в Cloudflare." }, { status: 501 });
    }

    return env.ASSETS.fetch(request);
  }
};

class ZunoRealtimeRoom {
  constructor(state) { this.state = state; }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket upgrade required", { status: 426 });
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.state.acceptWebSocket(server);
    server.send(JSON.stringify({ type: "ready" }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, message) {
    const payload = typeof message === "string" ? message : "";
    if (payload.length > 8192) return;
    for (const peer of this.state.getWebSockets()) {
      if (peer !== socket) { try { peer.send(payload); } catch {} }
    }
  }

  async webSocketClose(socket) { try { socket.close(); } catch {} }
  async webSocketError(socket) { try { socket.close(1011, "Realtime error"); } catch {} }
}
