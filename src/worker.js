export { ZunoRealtimeRoom };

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

    if (url.pathname.startsWith("/realtime/")) {
      const room = url.pathname.slice("/realtime/".length);
      if (!room || room.length > 120) return new Response("Invalid room", { status: 400 });
      return env.REALTIME.get(env.REALTIME.idFromName(room)).fetch(request);
    }

    if (url.pathname.startsWith("/api/")) {
      return Response.json({ error: "Cloudflare API migration is not complete yet." }, { status: 501 });
    }

    return env.ASSETS.fetch(request);
  }
};

class ZunoRealtimeRoom {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket upgrade required", { status: 426 });
    }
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
      if (peer !== socket) {
        try { peer.send(payload); } catch {}
      }
    }
  }

  async webSocketClose(socket) {
    try { socket.close(); } catch {}
  }

  async webSocketError(socket) {
    try { socket.close(1011, "Realtime error"); } catch {}
  }
}
