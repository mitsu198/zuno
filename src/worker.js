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

async function createNotification(env,{userId,actorId,kind,payload={}}) {
  const row=await env.DB.prepare("INSERT INTO notifications(user_id,actor_id,kind,payload) VALUES(?,?,?,?) RETURNING id,kind,payload,created_at").bind(userId,actorId,kind,JSON.stringify(payload)).first();
  const actor=await env.DB.prepare("SELECT id,username,avatar FROM users WHERE id=?").bind(actorId).first();
  const notification={...row,payload,actor};
  await publishRealtime(env,"notification:new",notification,{userId:String(userId)});
  return notification;
}

async function signMeteredToken(payload, secret, keyId) {
  const header = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT", kid: keyId })));
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const data = header + "." + body;
  const signature = await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw",new TextEncoder().encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]),new TextEncoder().encode(data));
  return data + "." + toBase64Url(signature);
}

async function publishRealtime(env,event,data,scope={}) {
  const id=env.REALTIME.idFromName("global");
  const stub=env.REALTIME.get(id);
  await stub.fetch("https://zuno.internal/publish",{method:"POST",headers:{"Content-Type":"application/json","X-Zuno-Internal":env.JWT_SECRET},body:JSON.stringify({event,data,scope})});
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
      const meUser = await authenticate(request, env);
      if (!meUser) return Response.json({ error: "Нужно войти в аккаунт" }, { status: 401 });
      const row = await env.DB.prepare("SELECT id,username,avatar,status,bio,custom_status,banner,preferences FROM users WHERE id=?").bind(meUser.id).first();
      if (!row) return Response.json({ error: "Аккаунт не найден" }, { status: 404 });
      let preferences = {};
      try { preferences = JSON.parse(row.preferences || "{}"); } catch {}
      return Response.json({ user: { ...safeUser(row), bio: row.bio, custom_status: row.custom_status, banner: row.banner }, preferences });
    }

    const mediaMatch = url.pathname.match(/^\/api\/media\/([a-f0-9-]{36})$/i);
    if (mediaMatch && request.method === "GET") {
      const media = await env.DB.prepare("SELECT mime_type,data_base64 FROM media_files WHERE id=?").bind(mediaMatch[1]).first();
      if (!media) return new Response("Not found", { status: 404 });
      const binary = Uint8Array.from(atob(media.data_base64), c => c.charCodeAt(0));
      return new Response(binary, { headers: { "Content-Type": media.mime_type, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
    }

    const user = url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/auth/") && !(url.pathname.startsWith("/api/media/") && request.method === "GET") ? await authenticate(request, env) : null;
    if (url.pathname.startsWith("/api/") && !["/api/health"].includes(url.pathname) && !url.pathname.startsWith("/api/auth/") && !user) {
      return Response.json({ error: "Нужно войти в аккаунт" }, { status: 401 });
    }

    if (url.pathname === "/api/media" && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { return Response.json({ error: "Некорректный файл" }, { status: 400 }); }
      const match = String(body.data_url || "").match(/^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/]+=*)$/);
      if (!match) return Response.json({ error: "Поддерживаются JPG, PNG, WebP и GIF" }, { status: 400 });
      const encoded = match[2];
      if (encoded.length > 420000) return Response.json({ error: "Картинка слишком большая. Максимум около 300 КБ после сжатия." }, { status: 413 });
      const id = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO media_files(id,owner_id,mime_type,data_base64) VALUES(?,?,?,?)").bind(id,user.id,match[1],encoded).run();
      const kind = body.kind === "avatar" ? "avatar" : body.kind === "banner" ? "banner" : "message";
      if (kind === "avatar" || kind === "banner") {
        const column = kind === "avatar" ? "avatar" : "banner";
        await env.DB.prepare("UPDATE users SET " + column + "=? WHERE id=?").bind("/api/media/" + id,user.id).run();
        const row = await env.DB.prepare("SELECT id,username,avatar,banner FROM users WHERE id=?").bind(user.id).first();
        return Response.json({ url: "/api/media/" + id, user: row });
      }
      return Response.json({ url: "/api/media/" + id, media_id: id }, { status: 201 });
    }

    if (url.pathname === "/api/notifications" && request.method === "GET") {
      const result=await env.DB.prepare("SELECT n.id,n.kind,n.payload,n.read_at,n.created_at,u.id AS actor_id,u.username AS actor_username,u.avatar AS actor_avatar FROM notifications n LEFT JOIN users u ON u.id=n.actor_id WHERE n.user_id=? ORDER BY n.created_at DESC LIMIT 40").bind(user.id).all();
      return Response.json({notifications:result.results.map(n=>({...n,payload:(()=>{try{return JSON.parse(n.payload||"{}")}catch{return {}}})(),actor:n.actor_id?{id:n.actor_id,username:n.actor_username,avatar:n.actor_avatar}:null}))});
    }

    const notificationReadMatch=url.pathname.match(/^\/api\/notifications\/(\d+)\/read$/);
    if(notificationReadMatch&&request.method==="PATCH"){
      const result=await env.DB.prepare("UPDATE notifications SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE id=? AND user_id=? RETURNING id").bind(Number(notificationReadMatch[1]),user.id).first();
      if(!result)return Response.json({error:"Уведомление не найдено"},{status:404});
      return Response.json({ok:true});
    }

    if(url.pathname==="/api/notifications/read-all"&&request.method==="POST"){
      await env.DB.prepare("UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE user_id=? AND read_at IS NULL").bind(user.id).run();
      return Response.json({ok:true});
    }

    if (url.pathname === "/api/communities" && request.method === "GET") {
      const result = await env.DB.prepare("SELECT c.id,c.name,c.invite_code,m.role FROM communities c JOIN memberships m ON m.community_id=c.id WHERE m.user_id=? ORDER BY c.created_at").bind(user.id).all();
      return Response.json({ communities: result.results });
    }

    if (url.pathname === "/api/communities" && request.method === "POST") {
      const body = await request.json();
      const name = String(body.name || "").trim().slice(0,64);
      if (!name) return Response.json({ error: "Укажи название" }, { status: 400 });
      const code = Array.from(crypto.getRandomValues(new Uint8Array(5)), b => b.toString(16).padStart(2,"0")).join("");
      try {
        const created = await env.DB.prepare("INSERT INTO communities(name,owner_id,invite_code) VALUES(?,?,?) RETURNING id,name,invite_code,owner_id,created_at").bind(name,user.id,code).first();
        const channel = await env.DB.prepare("INSERT INTO channels(community_id,name,kind) VALUES(?,'общий','text') RETURNING id,name,kind,community_id").bind(created.id).first();
        await env.DB.prepare("INSERT INTO memberships(user_id,community_id,role) VALUES(?,?,'owner')").bind(user.id,created.id).run();
        return Response.json({ community: created, channel }, { status: 201 });
      } catch {
        return Response.json({ error: "Не удалось создать сообщество" }, { status: 503 });
      }
    }

    if (url.pathname === "/api/communities/join" && request.method === "POST") {
      const body = await request.json();
      const code = String(body.code || "").trim();
      const community = await env.DB.prepare("SELECT * FROM communities WHERE invite_code=?").bind(code).first();
      if (!community) return Response.json({ error: "Приглашение не найдено" }, { status: 404 });
      await env.DB.prepare("INSERT OR IGNORE INTO memberships(user_id,community_id) VALUES(?,?)").bind(user.id,community.id).run();
      return Response.json({ community });
    }

    const channelsMatch = url.pathname.match(/^\/api\/communities\/(\d+)\/channels$/);
    if (channelsMatch && request.method === "GET") {
      const communityId = Number(channelsMatch[1]);
      const member = await env.DB.prepare("SELECT 1 AS ok FROM memberships WHERE user_id=? AND community_id=?").bind(user.id,communityId).first();
      if (!member) return Response.json({ error: "Нет доступа" }, { status: 403 });
      const result = await env.DB.prepare("SELECT id,name,kind FROM channels WHERE community_id=? ORDER BY id").bind(communityId).all();
      return Response.json({ channels: result.results });
    }

    if (channelsMatch && request.method === "POST") {
      const communityId = Number(channelsMatch[1]);
      const body = await request.json();
      const name = String(body.name || "").trim();
      if (!name || name.length > 48 || !/^[\p{L}\p{N}_-]+$/u.test(name)) return Response.json({ error: "Название канала должно содержать 1–48 букв, цифр, дефисов или подчёркиваний" }, { status: 400 });
      const membership = await env.DB.prepare("SELECT role FROM memberships WHERE user_id=? AND community_id=?").bind(user.id,communityId).first();
      if (!membership) return Response.json({ error: "Нет доступа к сообществу" }, { status: 403 });
      if (!["owner","admin","moderator"].includes(membership.role)) return Response.json({ error: "Создавать каналы могут только владелец и модераторы" }, { status: 403 });
      const channel = await env.DB.prepare("INSERT INTO channels(community_id,name,kind) VALUES(?,?,'text') RETURNING id,name,kind").bind(communityId,name).first();
      return Response.json({ channel }, { status: 201 });
    }

    const channelMessagesMatch = url.pathname.match(/^\/api\/channels\/(\d+)\/messages$/);
    if (channelMessagesMatch && request.method === "GET") {
      const channelId = Number(channelMessagesMatch[1]);
      const access = await env.DB.prepare("SELECT 1 AS ok FROM memberships m JOIN channels c ON c.community_id=m.community_id WHERE m.user_id=? AND c.id=?").bind(user.id,channelId).first();
      if (!access) return Response.json({ error: "Нет доступа" }, { status: 403 });
      const result = await env.DB.prepare(`
        SELECT m.id,m.channel_id,m.content,m.created_at,m.edited_at,m.reply_to,m.media_id,CASE WHEN mf.id IS NOT NULL THEN '/api/media/' || mf.id ELSE NULL END AS media_url,
          u.id AS user_id,u.username,u.avatar,
          ru.username AS reply_username,rm.content AS reply_content
        FROM messages m JOIN users u ON u.id=m.user_id
        LEFT JOIN media_files mf ON mf.id=m.media_id
        LEFT JOIN messages rm ON rm.id=m.reply_to
        LEFT JOIN users ru ON ru.id=rm.user_id
        WHERE m.channel_id=? ORDER BY m.created_at DESC LIMIT 60
      `).bind(channelId).all();
      const messages = result.results.reverse();
      for (const message of messages) {
        const reactions = await env.DB.prepare("SELECT emoji,COUNT(*) AS count,MAX(CASE WHEN user_id=? THEN 1 ELSE 0 END) AS reacted FROM message_reactions WHERE message_id=? GROUP BY emoji ORDER BY emoji").bind(user.id,message.id).all();
        message.reactions = reactions.results.map(r => ({ ...r, reacted: !!r.reacted }));
      }
      return Response.json({ messages });
    }

    if (channelMessagesMatch && request.method === "POST") {
      const channelId = Number(channelMessagesMatch[1]);
      const body = await request.json();
      const content = String(body.content || "").trim();
      const replyTo = body.reply_to ? Number(body.reply_to) : null;
      const mediaId = body.media_id ? String(body.media_id) : null;
      if ((!content && !mediaId) || content.length > 2000) return Response.json({ error: "Добавь текст или изображение" }, { status: 400 });
      if (mediaId) { const owned = await env.DB.prepare("SELECT id FROM media_files WHERE id=? AND owner_id=?").bind(mediaId,user.id).first(); if (!owned) return Response.json({ error: "Файл не найден" }, { status: 404 }); }
      const access = await env.DB.prepare("SELECT 1 AS ok FROM channels c JOIN memberships m ON m.community_id=c.community_id WHERE c.id=? AND m.user_id=?").bind(channelId,user.id).first();
      if (!access) return Response.json({ error: "Нет доступа" }, { status: 403 });
      if (replyTo) {
        const parent = await env.DB.prepare("SELECT id FROM messages WHERE id=? AND channel_id=?").bind(replyTo,channelId).first();
        if (!parent) return Response.json({ error: "Сообщение для ответа не найдено" }, { status: 400 });
      }
      const message = await env.DB.prepare("INSERT INTO messages(channel_id,user_id,content,reply_to,media_id) VALUES(?,?,?,?,?) RETURNING id,channel_id,content,created_at,reply_to,media_id").bind(channelId,user.id,content,replyTo,mediaId).first();
      if (message.media_id) message.media_url = "/api/media/" + message.media_id;
      message.user = { id: user.id, username: user.username };
      if (replyTo) {
        const parent = await env.DB.prepare("SELECT m.content,u.username FROM messages m JOIN users u ON u.id=m.user_id WHERE m.id=?").bind(replyTo).first();
        if (parent) { message.reply_content = parent.content; message.reply_username = parent.username; }
      }
      await publishRealtime(env,"message:new",message,{channelId:String(channelId)});
      return Response.json({ message }, { status: 201 });
    }

    if (url.pathname === "/api/friends" && request.method === "GET") {
      const [friends,incoming,outgoing] = await Promise.all([
        env.DB.prepare("SELECT u.id,u.username,u.avatar,CASE WHEN u.status='invisible' THEN 'offline' ELSE u.status END AS status,u.last_seen_at FROM friend_requests f JOIN users u ON u.id=CASE WHEN f.requester_id=? THEN f.recipient_id ELSE f.requester_id END WHERE (f.requester_id=? OR f.recipient_id=?) AND f.status='accepted' ORDER BY lower(u.username)").bind(user.id,user.id,user.id).all(),
        env.DB.prepare("SELECT f.id,u.id AS user_id,u.username,u.avatar FROM friend_requests f JOIN users u ON u.id=f.requester_id WHERE f.recipient_id=? AND f.status='pending' ORDER BY f.created_at DESC").bind(user.id).all(),
        env.DB.prepare("SELECT f.id,u.id AS user_id,u.username,u.avatar FROM friend_requests f JOIN users u ON u.id=f.recipient_id WHERE f.requester_id=? AND f.status='pending' ORDER BY f.created_at DESC").bind(user.id).all()
      ]);
      return Response.json({ friends: friends.results, incoming: incoming.results, outgoing: outgoing.results });
    }

    if (url.pathname === "/api/friends/request" && request.method === "POST") {
      const body = await request.json();
      const username = String(body.username || "").trim().toLowerCase();
      if (!username) return Response.json({ error: "Введи ник друга" }, { status: 400 });
      const target = await env.DB.prepare("SELECT id,username FROM users WHERE lower(username)=?").bind(username).first();
      if (!target) return Response.json({ error: "Пользователь не найден" }, { status: 404 });
      if (String(target.id) === String(user.id)) return Response.json({ error: "Нельзя добавить самого себя" }, { status: 400 });
      const existing = await env.DB.prepare("SELECT id,status,requester_id FROM friend_requests WHERE (requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?) ORDER BY id DESC LIMIT 1").bind(user.id,target.id,target.id,user.id).first();
      if (existing?.status === "accepted") return Response.json({ error: "Вы уже друзья" }, { status: 409 });
      if (existing?.status === "pending") {
        if (String(existing.requester_id) === String(target.id)) {
          await env.DB.prepare("UPDATE friend_requests SET status='accepted' WHERE id=?").bind(existing.id).run();
          await createNotification(env,{userId:target.id,actorId:user.id,kind:"friend_accepted",payload:{username:user.username}});
          await publishRealtime(env,"friend:accepted",{userId:String(user.id),username:user.username},{userId:String(target.id)});
          await publishRealtime(env,"friend:accepted",{userId:String(target.id),username:target.username},{userId:String(user.id)});
          return Response.json({ message: "Заявка принята", accepted: true });
        }
        return Response.json({ error: "Заявка уже отправлена" }, { status: 409 });
      }
      await env.DB.prepare("INSERT INTO friend_requests(requester_id,recipient_id) VALUES(?,?)").bind(user.id,target.id).run();
      await createNotification(env,{userId:target.id,actorId:user.id,kind:"friend_request",payload:{username:user.username}});
      await publishRealtime(env,"friend:request",{userId:String(user.id),username:user.username},{userId:String(target.id)});
      return Response.json({ message: "Заявка отправлена" }, { status: 201 });
    }

    const acceptMatch = url.pathname.match(/^\/api\/friends\/(\d+)\/accept$/);
    if (acceptMatch && request.method === "POST") {
      const result = await env.DB.prepare("UPDATE friend_requests SET status='accepted' WHERE id=? AND recipient_id=? AND status='pending' RETURNING id").bind(Number(acceptMatch[1]),user.id).first();
      if (!result) return Response.json({ error: "Заявка не найдена" }, { status: 404 });
      const requester = await env.DB.prepare("SELECT id,username FROM users WHERE id=(SELECT requester_id FROM friend_requests WHERE id=?)").bind(Number(acceptMatch[1])).first();
      await createNotification(env,{userId:requester.id,actorId:user.id,kind:"friend_accepted",payload:{username:user.username}});
      await publishRealtime(env,"friend:accepted",{userId:String(user.id),username:user.username},{userId:String(requester.id)});
      await publishRealtime(env,"friend:accepted",{userId:String(requester.id),username:requester.username},{userId:String(user.id)});
      return Response.json({ ok: true });
    }

    if (url.pathname === "/api/dms/recent" && request.method === "GET") {
      const result = await env.DB.prepare("SELECT u.id,u.username,u.avatar,m.content AS last_message,m.created_at AS last_message_at,(SELECT COUNT(*) FROM dm_messages unread WHERE unread.sender_id=u.id AND unread.recipient_id=? AND unread.read_at IS NULL) AS unread_count FROM users u JOIN friend_requests fr ON fr.status='accepted' AND ((fr.requester_id=? AND fr.recipient_id=u.id) OR (fr.requester_id=u.id AND fr.recipient_id=?)) JOIN dm_messages m ON m.id=(SELECT latest.id FROM dm_messages latest WHERE (latest.sender_id=? AND latest.recipient_id=u.id) OR (latest.sender_id=u.id AND latest.recipient_id=?) ORDER BY latest.created_at DESC,latest.id DESC LIMIT 1) ORDER BY m.created_at DESC LIMIT 30").bind(user.id,user.id,user.id,user.id,user.id).all();
      return Response.json({ conversations: result.results });
    }
    if (url.pathname === "/api/dms/unread" && request.method === "GET") {
      const result=await env.DB.prepare("SELECT sender_id,COUNT(*) AS count FROM dm_messages WHERE recipient_id=? AND read_at IS NULL GROUP BY sender_id").bind(user.id).all();
      return Response.json({unread:Object.fromEntries(result.results.map(row=>[String(row.sender_id),row.count]))});
    }

    const dmReadMatch=url.pathname.match(/^\/api\/dms\/(\d+)\/read$/);
    if(dmReadMatch&&request.method==="POST"){
      const otherId=Number(dmReadMatch[1]);
      const friendship=await env.DB.prepare("SELECT 1 AS ok FROM friend_requests WHERE status='accepted' AND ((requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?))").bind(user.id,otherId,otherId,user.id).first();
      if(!friendship)return Response.json({error:"Личные сообщения доступны только друзьям"},{status:403});
      await env.DB.prepare("UPDATE dm_messages SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE sender_id=? AND recipient_id=? AND read_at IS NULL").bind(otherId,user.id).run();
      await publishRealtime(env,"dm:read",{readerId:String(user.id)},{userId:String(otherId)});
      return Response.json({ok:true});
    }
    const dmMatch = url.pathname.match(/^\/api\/dms\/(\d+)$/);
    if (dmMatch && (request.method === "GET" || request.method === "POST")) {
      const otherId = Number(dmMatch[1]);
      const friendship = await env.DB.prepare("SELECT 1 AS ok FROM friend_requests WHERE status='accepted' AND ((requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?))").bind(user.id,otherId,otherId,user.id).first();
      if (!friendship) return Response.json({ error: request.method === "GET" ? "Личные сообщения доступны только друзьям" : "Сначала добавь пользователя в друзья" }, { status: 403 });
      if (request.method === "GET") {
        await env.DB.prepare("UPDATE dm_messages SET read_at=COALESCE(read_at,CURRENT_TIMESTAMP) WHERE sender_id=? AND recipient_id=? AND read_at IS NULL").bind(otherId,user.id).run();
        await publishRealtime(env,"dm:read",{readerId:String(user.id)},{userId:String(otherId)});
        const result = await env.DB.prepare("SELECT m.id,m.content,m.created_at,m.sender_id,u.username,m.media_id,m.read_at,CASE WHEN mf.id IS NOT NULL THEN '/api/media/' || mf.id ELSE NULL END AS media_url FROM dm_messages m JOIN users u ON u.id=m.sender_id LEFT JOIN media_files mf ON mf.id=m.media_id WHERE (m.sender_id=? AND m.recipient_id=?) OR (m.sender_id=? AND m.recipient_id=?) ORDER BY m.created_at DESC LIMIT 100").bind(user.id,otherId,otherId,user.id).all();
        return Response.json({ messages: result.results.reverse() });
      }
      const body = await request.json();
      const content = String(body.content || "").trim();
      const mediaId = body.media_id ? String(body.media_id) : null;
      if ((!content && !mediaId) || content.length > 2000) return Response.json({ error: "Добавь текст или изображение" }, { status: 400 });
      if (mediaId) { const owned = await env.DB.prepare("SELECT id FROM media_files WHERE id=? AND owner_id=?").bind(mediaId,user.id).first(); if (!owned) return Response.json({ error: "Файл не найден" }, { status: 404 }); }
      const message = await env.DB.prepare("INSERT INTO dm_messages(sender_id,recipient_id,content,media_id) VALUES(?,?,?,?) RETURNING id,content,created_at,sender_id,media_id").bind(user.id,otherId,content,mediaId).first();
      if (message.media_id) message.media_url = "/api/media/" + message.media_id;
      message.username = user.username;
      message.sender_id = user.id;
      await createNotification(env,{userId:otherId,actorId:user.id,kind:"dm",payload:{messageId:message.id,preview:content.slice(0,120)}});
      await publishRealtime(env,"dm:new",message,{userId:String(otherId)});
      return Response.json({ message }, { status: 201 });
    }

    const profileMatch = url.pathname.match(/^\/api\/users\/(\d+)$/);
    if (profileMatch && request.method === "GET") {
      const profile = await env.DB.prepare("SELECT id,username,avatar,banner,bio,custom_status,status,created_at FROM users WHERE id=?").bind(Number(profileMatch[1])).first();
      if (!profile) return Response.json({ error: "Пользователь не найден" }, { status: 404 });
      const profileId = Number(profileMatch[1]);
      const [friends, communities, channelMessages, directMessages] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS total FROM friend_requests WHERE status='accepted' AND (requester_id=? OR recipient_id=?)").bind(profileId, profileId).first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM memberships WHERE user_id=?").bind(profileId).first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM messages WHERE user_id=?").bind(profileId).first(),
        env.DB.prepare("SELECT COUNT(*) AS total FROM dm_messages WHERE sender_id=?").bind(profileId).first()
      ]);
      const stats = { friends: friends?.total || 0, communities: communities?.total || 0, messages: (channelMessages?.total || 0) + (directMessages?.total || 0) };
      profile.stats = stats;
      const xp = stats.messages * 5 + stats.friends * 25 + stats.communities * 50;
      const level = Math.floor(Math.sqrt(xp / 100)) + 1;
      const levelStart = (level - 1) * (level - 1) * 100;
      const nextLevel = level * level * 100;
      profile.progress = { xp, level, current: xp - levelStart, required: nextLevel - levelStart, percent: Math.min(100, Math.floor(((xp - levelStart) / (nextLevel - levelStart)) * 100)) };
      profile.achievements = [
        { id: "hello", icon: "✉", title: "Первое слово", description: "Отправь первое сообщение", current: Math.min(stats.messages,1), target: 1, unlocked: stats.messages >= 1 },
        { id: "talkative", icon: "💬", title: "На одной волне", description: "Отправь 100 сообщений", current: Math.min(stats.messages,100), target: 100, unlocked: stats.messages >= 100 },
        { id: "friend", icon: "🤝", title: "Не один", description: "Найди первого друга", current: Math.min(stats.friends,1), target: 1, unlocked: stats.friends >= 1 },
        { id: "popular", icon: "⭐", title: "Своя компания", description: "Собери 5 друзей", current: Math.min(stats.friends,5), target: 5, unlocked: stats.friends >= 5 },
        { id: "founder", icon: "🏠", title: "Основатель", description: "Вступи в первое сообщество", current: Math.min(stats.communities,1), target: 1, unlocked: stats.communities >= 1 },
        { id: "explorer", icon: "🌐", title: "Исследователь", description: "Стань участником 3 сообществ", current: Math.min(stats.communities,3), target: 3, unlocked: stats.communities >= 3 }
      ];
      return Response.json({ profile });
    }

    if (url.pathname === "/api/me/profile" && request.method === "PATCH") {
      const body = await request.json();
      const bio = String(body.bio ?? "").trim();
      const customStatus = String(body.custom_status ?? "").trim();
      const status = String(body.status ?? "online");
      if (bio.length > 190 || customStatus.length > 64) return Response.json({ error: "Описание до 190, статус до 64 символов" }, { status: 400 });
      if (!["online","idle","dnd","invisible"].includes(status)) return Response.json({ error: "Некорректный статус" }, { status: 400 });
      const row = await env.DB.prepare("UPDATE users SET bio=?,custom_status=?,status=? WHERE id=? RETURNING id,username,avatar,bio,custom_status,status,banner").bind(bio,customStatus,status,user.id).first();
      return Response.json({ user: row });
    }

    if (url.pathname === "/api/me/preferences" && request.method === "PATCH") {
      const body = await request.json();
      const allowed = { theme:["dark","light"], compact:["true","false"], sounds:["true","false"] };
      const key = String(body.key || ""), value = String(body.value);
      if (!allowed[key] || !allowed[key].includes(value)) return Response.json({ error: "Неизвестная настройка" }, { status: 400 });
      const row = await env.DB.prepare("SELECT preferences FROM users WHERE id=?").bind(user.id).first();
      let preferences = {};
      try { preferences = JSON.parse(row?.preferences || "{}"); } catch {}
      preferences[key] = value;
      await env.DB.prepare("UPDATE users SET preferences=? WHERE id=?").bind(JSON.stringify(preferences),user.id).run();
      return Response.json({ preferences });
    }

    if (url.pathname === "/api/search" && request.method === "GET") {
      const q = String(url.searchParams.get("q") || "").trim().slice(0,80);
      if (q.length < 2) return Response.json({ error: "Введи минимум 2 символа" }, { status: 400 });
      const pattern = "%" + q + "%";
      const [messages,users] = await Promise.all([
        env.DB.prepare("SELECT m.id,m.content,m.created_at,c.id AS channel_id,c.name AS channel_name,c.community_id,u.username FROM messages m JOIN channels c ON c.id=m.channel_id JOIN memberships mb ON mb.community_id=c.community_id AND mb.user_id=? JOIN users u ON u.id=m.user_id WHERE m.content LIKE ? ORDER BY m.created_at DESC LIMIT 25").bind(user.id,pattern).all(),
        env.DB.prepare("SELECT id,username,avatar,status FROM users WHERE id<>? AND lower(username) LIKE lower(?) ORDER BY username LIMIT 10").bind(user.id,pattern).all()
      ]);
      return Response.json({ messages: messages.results, users: users.results });
    }

    const editMatch = url.pathname.match(/^\/api\/channels\/(\d+)\/messages\/(\d+)$/);
    if (editMatch && request.method === "PATCH") {
      const [channelId,messageId] = editMatch.slice(1).map(Number);
      const body = await request.json();
      const content = String(body.content || "").trim();
      if (!content || content.length > 2000) return Response.json({ error: "Сообщение должно быть от 1 до 2000 символов" }, { status: 400 });
      const access = await env.DB.prepare("SELECT m.user_id,mb.role FROM messages m JOIN channels c ON c.id=m.channel_id JOIN memberships mb ON mb.community_id=c.community_id AND mb.user_id=? WHERE m.id=? AND m.channel_id=?").bind(user.id,messageId,channelId).first();
      if (!access) return Response.json({ error: "Сообщение не найдено" }, { status: 404 });
      if (String(access.user_id) !== String(user.id) && !["owner","admin","moderator"].includes(access.role)) return Response.json({ error: "Недостаточно прав" }, { status: 403 });
      const message = await env.DB.prepare("UPDATE messages SET content=?,edited_at=CURRENT_TIMESTAMP WHERE id=? AND channel_id=? RETURNING id,channel_id,content,created_at,edited_at,user_id").bind(content,messageId,channelId).first();
      await publishRealtime(env,"message:updated",message,{channelId:String(channelId)});
      return Response.json({ message });
    }

    if (editMatch && request.method === "DELETE") {
      const [channelId,messageId] = editMatch.slice(1).map(Number);
      const access = await env.DB.prepare("SELECT m.user_id,mb.role FROM messages m JOIN channels c ON c.id=m.channel_id JOIN memberships mb ON mb.community_id=c.community_id AND mb.user_id=? WHERE m.id=? AND m.channel_id=?").bind(user.id,messageId,channelId).first();
      if (!access) return Response.json({ error: "Сообщение не найдено" }, { status: 404 });
      if (String(access.user_id) !== String(user.id) && !["owner","admin","moderator"].includes(access.role)) return Response.json({ error: "Недостаточно прав" }, { status: 403 });
      await env.DB.prepare("DELETE FROM messages WHERE id=? AND channel_id=?").bind(messageId,channelId).run();
      await publishRealtime(env,"message:deleted",{id:String(messageId),channel_id:String(channelId)},{channelId:String(channelId)});
      return Response.json({ deleted: true });
    }

    const reactionMatch = url.pathname.match(/^\/api\/channels\/(\d+)\/messages\/(\d+)\/reactions$/);
    if (reactionMatch && request.method === "POST") {
      const [channelId,messageId] = reactionMatch.slice(1).map(Number);
      const body = await request.json();
      const emoji = String(body.emoji || "").trim();
      if (!emoji || Array.from(emoji).length > 8 || /[\u0000-\u001f]/u.test(emoji)) return Response.json({ error: "Некорректная реакция" }, { status: 400 });
      const access = await env.DB.prepare("SELECT 1 AS ok FROM messages m JOIN channels c ON c.id=m.channel_id JOIN memberships mb ON mb.community_id=c.community_id WHERE m.id=? AND m.channel_id=? AND mb.user_id=?").bind(messageId,channelId,user.id).first();
      if (!access) return Response.json({ error: "Сообщение не найдено" }, { status: 404 });
      const existing = await env.DB.prepare("DELETE FROM message_reactions WHERE message_id=? AND user_id=? AND emoji=? RETURNING id").bind(messageId,user.id,emoji).first();
      if (!existing) await env.DB.prepare("INSERT OR IGNORE INTO message_reactions(message_id,user_id,emoji) VALUES(?,?,?)").bind(messageId,user.id,emoji).run();
      const result = await env.DB.prepare("SELECT emoji,COUNT(*) AS count,MAX(CASE WHEN user_id=? THEN 1 ELSE 0 END) AS reacted FROM message_reactions WHERE message_id=? GROUP BY emoji ORDER BY emoji").bind(user.id,messageId).all();
      const reactions = result.results.map(x => ({ ...x, reacted: !!x.reacted }));
      await publishRealtime(env,"message:reactions",{id:String(messageId),channel_id:String(channelId),reactions},{channelId:String(channelId)});
      return Response.json({ reactions });
    }

    const voiceRoomsMatch = url.pathname.match(/^\/api\/communities\/(\d+)\/voice-rooms$/);
    if (voiceRoomsMatch && request.method === "GET") {
      const communityId = Number(voiceRoomsMatch[1]);
      const member = await env.DB.prepare("SELECT 1 AS ok FROM memberships WHERE community_id=? AND user_id=?").bind(communityId,user.id).first();
      if (!member) return Response.json({ error: "Нет доступа" }, { status: 403 });
      const rooms = await env.DB.prepare("SELECT id,name FROM voice_rooms WHERE community_id=? ORDER BY id").bind(communityId).all();
      return Response.json({ rooms: rooms.results });
    }

    if (voiceRoomsMatch && request.method === "POST") {
      const communityId = Number(voiceRoomsMatch[1]);
      const body = await request.json();
      const name = String(body.name || "").trim().slice(0,48);
      if (!name) return Response.json({ error: "Укажи название комнаты" }, { status: 400 });
      const member = await env.DB.prepare("SELECT 1 AS ok FROM memberships WHERE community_id=? AND user_id=?").bind(communityId,user.id).first();
      if (!member) return Response.json({ error: "Нет доступа" }, { status: 403 });
      const room = await env.DB.prepare("INSERT INTO voice_rooms(community_id,name,created_by) VALUES(?,?,?) RETURNING id,name").bind(communityId,name,user.id).first();
      return Response.json({ room }, { status: 201 });
    }

    const voiceTokenMatch = url.pathname.match(/^\/api\/voice\/token\/(\d+)$/);
    if (voiceTokenMatch && request.method === "GET") {
      const keyId = env.METERED_KEY_ID;
      const secret = env.METERED_SECRET;
      if (!keyId || !secret) return Response.json({ error: "Metered не настроен на сервере" }, { status: 503 });
      const roomId = Number(voiceTokenMatch[1]);
      const room = await env.DB.prepare("SELECT r.id FROM voice_rooms r JOIN memberships m ON m.community_id=r.community_id WHERE r.id=? AND m.user_id=?").bind(roomId,user.id).first();
      if (!room) return Response.json({ error: "Нет доступа к голосовой комнате" }, { status: 403 });
      const channel = "zuno-voice-room-" + String(room.id);
      const token = await signMeteredToken({
        sub: String(user.id),
        channels: [channel],
        permissions: ["publish","subscribe","presence","send"],
        peerMetadata: { username: user.username, avatarUrl: user.avatar || null },
        exp: Math.floor(Date.now()/1000) + 3600
      }, secret, keyId);
      return Response.json({ token, channel });
    }

    if (url.pathname.startsWith("/realtime/")) {
      const room = url.pathname.slice("/realtime/".length);
      if (!room || room.length > 120) return new Response("Invalid room", { status: 400 });
      const token = url.searchParams.get("token") || "";
      const authRequest = new Request(request, { headers: new Headers(request.headers) });
      authRequest.headers.set("Authorization", "Bearer " + token);
      const realtimeUser = await authenticate(authRequest, env);
      if (!realtimeUser) return new Response("Unauthorized", { status: 401 });
      const headers = new Headers(request.headers);
      headers.set("X-Zuno-User-Id", String(realtimeUser.id));
      headers.set("X-Zuno-Username", String(realtimeUser.username || ""));
      headers.set("X-Zuno-Avatar", String(realtimeUser.avatar || ""));
      const forwarded = new Request(request, { headers });
      return env.REALTIME.get(env.REALTIME.idFromName("global")).fetch(forwarded);
    }

    if (url.pathname.startsWith("/api/")) {
      return Response.json({ error: "Этот раздел ещё переносится в Cloudflare." }, { status: 501 });
    }

    return env.ASSETS.fetch(request);
  }
};

class ZunoRealtimeRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.calls = new Map();
    this.ready = this.state.blockConcurrencyWhile(async () => {
      const stored = await this.state.storage.list({ prefix: "call:" });
      for (const [key, value] of stored) this.calls.set(key.slice(5), value);
    });
  }

  send(socket, event, data = {}) {
    try { socket.send(JSON.stringify({ event, data })); } catch {}
  }

  peers() { return this.state.getWebSockets(); }

  attachment(socket) {
    try { return socket.deserializeAttachment() || {}; } catch { return {}; }
  }

  broadcast(event, data, filter = () => true, except = null) {
    for (const socket of this.peers()) {
      if (socket !== except && filter(this.attachment(socket))) this.send(socket,event,data);
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/publish" && request.method === "POST") {
      if (!this.env.JWT_SECRET || request.headers.get("X-Zuno-Internal") !== this.env.JWT_SECRET) return new Response("Forbidden",{status:403});
      const packet = await request.json();
      const scope = packet.scope || {};
      this.broadcast(packet.event,packet.data,a => {
        if (scope.channelId && !(a.channels || []).includes(String(scope.channelId))) return false;
        if (scope.userId && String(a.userId) !== String(scope.userId)) return false;
        return true;
      });
      return Response.json({ok:true});
    }
    if (request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket upgrade required", { status: 426 });
    const userId = request.headers.get("X-Zuno-User-Id");
    const username = request.headers.get("X-Zuno-Username");
    if (!userId || !username) return new Response("Unauthorized", { status: 401 });
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    server.serializeAttachment({ id: crypto.randomUUID(), userId, username, avatar: request.headers.get("X-Zuno-Avatar") || "", channels: [], voiceRoom: null });
    this.state.acceptWebSocket(server);
    this.send(server,"connect",{ id: this.attachment(server).id });
    return new Response(null,{status:101,webSocket:client});
  }

  async webSocketMessage(socket, raw) {
    await this.ready;
    if (typeof raw !== "string" || raw.length > 12000) return;
    let packet;
    try { packet = JSON.parse(raw); } catch { return; }
    const event = String(packet.event || "");
    const data = packet.data || {};
    const own = this.attachment(socket);
    if (!event || !own.userId) return;

    if (event === "channel:join") {
      const channelId = Number(data.channelId ?? data);
      const access = await this.env.DB.prepare("SELECT 1 AS ok FROM channels c JOIN memberships m ON m.community_id=c.community_id WHERE c.id=? AND m.user_id=?").bind(channelId,own.userId).first();
      if (!access) return this.send(socket,"realtime:error",{message:"Нет доступа к каналу"});
      own.channels = [String(channelId)];
      socket.serializeAttachment(own);
      return;
    }

    if (event === "dm:typing:start" || event === "dm:typing:stop") {
      const toUserId=String(data.toUserId||"");
      if(!/^\d+$/.test(toUserId)||toUserId===String(own.userId))return;
      const friendship=await this.env.DB.prepare("SELECT 1 AS ok FROM friend_requests WHERE status='accepted' AND ((requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?))").bind(own.userId,toUserId,toUserId,own.userId).first();
      if(!friendship)return;
      this.broadcast("dm:typing",{user_id:own.userId,username:own.username,active:event==="dm:typing:start"},a=>String(a.userId)===toUserId,socket);
      return;
    }

    if (event === "typing:start" || event === "typing:stop") {
      const channelId=String(Number(data.channelId));
      if (!channelId || !(own.channels || []).includes(channelId)) return;
      this.broadcast("typing:update",{channel_id:channelId,user_id:own.userId,username:own.username,active:event==="typing:start"},a=>(a.channels||[]).includes(channelId),socket);
      return;
    }

    if (event === "channel:leave") {
      const channelId = String(data.channelId ?? data);
      own.channels = (own.channels || []).filter(id => id !== channelId);
      socket.serializeAttachment(own);
      return;
    }

    if (event === "voice:join") {
      const roomId = Number(data.roomId);
      const access = await this.env.DB.prepare("SELECT 1 AS ok FROM voice_rooms r JOIN memberships m ON m.community_id=r.community_id WHERE r.id=? AND m.user_id=?").bind(roomId,own.userId).first();
      if (!access) return this.send(socket,"voice:error",{message:"Нет доступа к комнате"});
      const room = String(roomId);
      const members = this.peers().filter(p => this.attachment(p).voiceRoom === room);
      if (members.length >= 10) return this.send(socket,"voice:error",{message:"Комната заполнена — максимум 10 участников"});
      if (own.voiceRoom) this.leaveVoice(socket,own);
      const peers = members.map(p => { const a=this.attachment(p); return {socketId:a.id,userId:a.userId,username:a.username}; });
      own.voiceRoom = room; socket.serializeAttachment(own);
      this.send(socket,"voice:members",{roomId:room,members:peers});
      this.broadcast("voice:user-joined",{socketId:own.id,userId:own.userId,username:own.username},a=>a.voiceRoom===room,socket);
      return;
    }

    if (event === "voice:leave") return this.leaveVoice(socket,own);
    if (event === "voice:signal") {
      if (!own.voiceRoom || !data.toSocketId || !data.payload) return;
      const target = this.peers().find(p => this.attachment(p).id === String(data.toSocketId) && this.attachment(p).voiceRoom === own.voiceRoom);
      if (target) this.send(target,"voice:signal",{fromSocketId:own.id,payload:data.payload});
      return;
    }

    if (event === "call:invite") {
      const toUserId=String(data.toUserId || ""), mode=data.mode;
      if (!toUserId || toUserId===own.userId || !["audio","video"].includes(mode)) return this.send(socket,"call:error",{message:"Некорректный вызов"});
      if ([...this.calls.values()].some(c=>c.callerSocketId===own.id||c.calleeSocketId===own.id)) return this.send(socket,"call:error",{message:"Ты уже участвуешь в звонке"});
      const friendship=await this.env.DB.prepare("SELECT 1 AS ok FROM friend_requests WHERE status='accepted' AND ((requester_id=? AND recipient_id=?) OR (requester_id=? AND recipient_id=?))").bind(own.userId,toUserId,toUserId,own.userId).first();
      if (!friendship) return this.send(socket,"call:error",{message:"Звонить можно только друзьям"});
      const target=this.peers().find(p=>this.attachment(p).userId===toUserId && ![...this.calls.values()].some(c=>c.callerSocketId===this.attachment(p).id||c.calleeSocketId===this.attachment(p).id));
      if (!target) return this.send(socket,"call:error",{message:"Друг сейчас не в сети или занят"});
      const targetData=this.attachment(target), callId=crypto.randomUUID().replace(/-/g,"");
      const call = {callerSocketId:own.id,calleeSocketId:targetData.id,mode,callerUserId:own.userId,calleeUserId:toUserId};
      this.calls.set(callId,call);
      await this.state.storage.put("call:"+callId,call);
      this.send(target,"call:incoming",{callId,mode,from:{id:own.userId,username:own.username}});
      return this.send(socket,"call:ringing",{callId,mode,toUserId});
    }

    if (event.startsWith("call:")) {
      const callId=String(data.callId || ""), call=this.calls.get(callId);
      if (!call) return;
      if (event==="call:accept" && call.calleeSocketId===own.id) {
        call.accepted=true;
        await this.state.storage.put("call:"+callId,call);
        this.send(socket,"call:accepted",{callId,role:"callee",mode:call.mode});
        const peer=this.peers().find(p=>this.attachment(p).id===call.callerSocketId);
        if(peer)this.send(peer,"call:accepted",{callId,role:"caller",mode:call.mode});
      } else if (event==="call:signal" && call.accepted && (call.callerSocketId===own.id||call.calleeSocketId===own.id)) {
        const peerId=call.callerSocketId===own.id?call.calleeSocketId:call.callerSocketId;
        const peer=this.peers().find(p=>this.attachment(p).id===peerId);
        if(peer)this.send(peer,"call:signal",{callId,payload:data.payload});
      } else if (event==="call:reject" && call.calleeSocketId===own.id) {
        const peer=this.peers().find(p=>this.attachment(p).id===call.callerSocketId);
        if(peer)this.send(peer,"call:rejected",{callId});
        this.calls.delete(callId);
        await this.state.storage.delete("call:"+callId);
      } else if (event==="call:end" && (call.callerSocketId===own.id||call.calleeSocketId===own.id)) {
        const peerId=call.callerSocketId===own.id?call.calleeSocketId:call.callerSocketId;
        const peer=this.peers().find(p=>this.attachment(p).id===peerId);
        if(peer)this.send(peer,"call:ended",{callId});
        this.calls.delete(callId);
        await this.state.storage.delete("call:"+callId);
      }
    }
  }

  leaveVoice(socket, own) {
    const room=own.voiceRoom;
    if(!room)return;
    this.broadcast("voice:user-left",{socketId:own.id},a=>a.voiceRoom===room,socket);
    own.voiceRoom=null; socket.serializeAttachment(own);
  }

  async webSocketClose(socket) {
    await this.ready;
    const own=this.attachment(socket);
    this.leaveVoice(socket,own);
    const anotherSession=this.peers().some(p=>p!==socket&&this.attachment(p).userId===own.userId);
    if(!anotherSession&&own.userId){
      await this.env.DB.prepare("UPDATE users SET last_seen_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(own.userId).run();
    }
    for(const [id,call] of this.calls) {
      if(call.callerSocketId===own.id||call.calleeSocketId===own.id) {
        const peerId=call.callerSocketId===own.id?call.calleeSocketId:call.callerSocketId;
        const peer=this.peers().find(p=>this.attachment(p).id===peerId);
        if(peer)this.send(peer,"call:ended",{callId:id});
        this.calls.delete(id);
        await this.state.storage.delete("call:"+id);
      }
    }
  }

  async webSocketError(socket) { try { socket.close(1011,"Realtime error"); } catch {} }
}
