require("dotenv").config();
const express = require("express");
const http = require("http");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const activeUserSockets = new Map();
const PORT = process.env.PORT || 3000;
if (process.env.NODE_ENV === "production" && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32 || process.env.JWT_SECRET === "dev-only-change-this-secret")) {
  throw new Error("JWT_SECRET must be a unique secret of at least 32 characters in production");
}
const JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-this-secret";
const pool = process.env.DATABASE_URL ? new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false }
}) : null;

app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self)");
  next();
});
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

async function query(sql, params = []) {
  if (!pool) throw new Error("DATABASE_NOT_CONFIGURED");
  return pool.query(sql, params);
}
async function initDb() {
  if (!pool) return;
  await query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY, username VARCHAR(24) UNIQUE NOT NULL,
      email VARCHAR(255) UNIQUE, password_hash TEXT NOT NULL,
      email_verified BOOLEAN NOT NULL DEFAULT TRUE,
      avatar TEXT, status VARCHAR(16) NOT NULL DEFAULT 'online',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS bio VARCHAR(190) NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS custom_status VARCHAR(64) NOT NULL DEFAULT '';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS banner TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS preferences JSONB NOT NULL DEFAULT '{}'::jsonb;

    ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_unique ON users (lower(username));
    CREATE TABLE IF NOT EXISTS pending_email_verifications (
      email VARCHAR(255) PRIMARY KEY,
      username VARCHAR(24) NOT NULL,
      password_hash TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS pending_verifications_username_unique
      ON pending_email_verifications(username);
    CREATE TABLE IF NOT EXISTS communities (
      id BIGSERIAL PRIMARY KEY, name VARCHAR(64) NOT NULL,
      owner_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      invite_code VARCHAR(16) UNIQUE NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS memberships (
      user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
      community_id BIGINT REFERENCES communities(id) ON DELETE CASCADE,
      role VARCHAR(16) NOT NULL DEFAULT 'member',
      PRIMARY KEY(user_id, community_id)
    );
    CREATE TABLE IF NOT EXISTS channels (
      id BIGSERIAL PRIMARY KEY, community_id BIGINT REFERENCES communities(id) ON DELETE CASCADE,
      name VARCHAR(48) NOT NULL, kind VARCHAR(12) NOT NULL DEFAULT 'text',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS messages (
      id BIGSERIAL PRIMARY KEY, channel_id BIGINT REFERENCES channels(id) ON DELETE CASCADE,
      user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
      content VARCHAR(2000) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS messages_channel_created ON messages(channel_id, created_at DESC);
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
    ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to BIGINT REFERENCES messages(id) ON DELETE SET NULL;
    CREATE TABLE IF NOT EXISTS message_reactions (
      id BIGSERIAL PRIMARY KEY,
      message_id BIGINT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      emoji VARCHAR(16) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(message_id,user_id,emoji)
    );
    CREATE INDEX IF NOT EXISTS message_reactions_message ON message_reactions(message_id);

    CREATE TABLE IF NOT EXISTS friend_requests (
      id BIGSERIAL PRIMARY KEY,
      requester_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(requester_id, recipient_id),
      CHECK(requester_id <> recipient_id)
    );
    CREATE TABLE IF NOT EXISTS dm_messages (
      id BIGSERIAL PRIMARY KEY,
      sender_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content VARCHAR(2000) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS dm_pair_created ON dm_messages(sender_id, recipient_id, created_at);
    CREATE TABLE IF NOT EXISTS voice_rooms (
      id BIGSERIAL PRIMARY KEY,
      community_id BIGINT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
      name VARCHAR(48) NOT NULL,
      created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS voice_rooms_community ON voice_rooms(community_id,id);

  `);
}
function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: "Нужно войти в аккаунт" }); }
}
const safeUser = u => ({ id: u.id, username: u.username, avatar: u.avatar || null, status: u.status || "online" });
async function publishPresence(userId) {
  const id = String(userId);
  let manualStatus = "online";
  try {
    const current = await query("SELECT status FROM users WHERE id=$1", [id]);
    manualStatus = current.rows[0]?.status || "online";
  } catch { return; }
  const connected = Boolean(activeUserSockets.get(id)?.size);
  const visibleStatus = !connected || manualStatus === "invisible" ? "offline" : manualStatus;
  try {
    const friends = await query(
      "SELECT CASE WHEN requester_id=$1 THEN recipient_id ELSE requester_id END AS id FROM friend_requests WHERE status='accepted' AND (requester_id=$1 OR recipient_id=$1)",
      [id]
    );
    for (const friend of friends.rows) {
      io.to("user:" + friend.id).emit("presence:update", { userId: id, status: visibleStatus });
    }
  } catch {}
  return { userId: id, status: manualStatus, visibleStatus };
}

app.get("/api/health", async (_req, res) => {
  let database = "not-configured";
  if (pool) { try { await query("SELECT 1"); database = "connected"; } catch { database = "error"; } }
  res.json({ ok: true, app: "ZUNO", database });
});
const crypto = require("crypto");
function hashEmailCode(email, code) {
  return crypto.createHmac("sha256", JWT_SECRET).update(email + ":" + code).digest("hex");
}
async function sendVerificationEmail(email, code) {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) throw new Error("EMAIL_NOT_CONFIGURED");
  const senderName = process.env.EMAIL_FROM_NAME || "ZUNO";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Authorization": `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: `${senderName} <${process.env.EMAIL_FROM}>`,
      to: [email],
      subject: "Код подтверждения ZUNO",
      html: `<div style="background:#111116;padding:36px 18px;font-family:Arial,sans-serif;color:#f5f2ff"><div style="max-width:480px;margin:auto;background:#1b1a24;border:1px solid #39334b;border-radius:18px;padding:32px"><div style="font-size:26px;font-weight:800;letter-spacing:3px;color:#a990ff">ZUNO</div><h1 style="font-size:22px;margin:26px 0 8px">Подтверди свою почту</h1><p style="color:#aaa6b7">Введи этот код в приложении, чтобы завершить регистрацию.</p><div style="font-size:34px;font-weight:800;letter-spacing:10px;background:#282338;border-radius:12px;padding:18px;text-align:center;margin:24px 0;color:#fff">${code}</div><p style="color:#888494;font-size:13px">Код действует 10 минут. Если ты не регистрировался в ZUNO, просто проигнорируй это письмо.</p></div></div>`,
      text: `Код подтверждения ZUNO: ${code}. Код действует 10 минут. Если ты не регистрировался, проигнорируй это письмо.`
    })
  });
  if (!response.ok) {
    const details = await response.text().catch(() => "");
    console.error("Resend rejected verification message:", response.status, details.slice(0, 300));
    throw new Error("EMAIL_SEND_FAILED");
  }
}
const authAttempts = new Map();
function authRateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip + ":" + req.path;
  const current = authAttempts.get(key);
  if (!current || current.resetAt <= now) { authAttempts.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 }); return next(); }
  if (current.count >= 30) { res.setHeader("Retry-After", String(Math.ceil((current.resetAt - now) / 1000))); return res.status(429).json({ error: "Слишком много попыток. Попробуй позже." }); }
  current.count += 1;
  next();
}
setInterval(() => { const now = Date.now(); for (const [key, value] of authAttempts) if (value.resetAt <= now) authAttempts.delete(key); }, 5 * 60 * 1000).unref();

app.post("/api/auth/register", authRateLimit, async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) return res.status(400).json({ error: "Ник: 3–24 символа, латиница, цифры и _" });
    if (password.length < 8 || password.length > 128) return res.status(400).json({ error: "Пароль должен быть от 8 до 128 символов" });
    const passwordHash = await bcrypt.hash(password, 12);
    const result = await query("INSERT INTO users(username,password_hash,email_verified) VALUES($1,$2,TRUE) RETURNING id,username,avatar,status", [username, passwordHash]);
    const user = safeUser(result.rows[0]);
    res.status(201).json({ token: jwt.sign(user, JWT_SECRET, { expiresIn: "30d" }), user });
  } catch (e) {
    if (e.code === "23505") return res.status(409).json({ error: "Этот ник уже занят. Выбери другой." });
    res.status(503).json({ error: e.message === "DATABASE_NOT_CONFIGURED" ? "База данных ещё не подключена" : "Не удалось создать аккаунт" });
  }
});
app.post("/api/auth/login", authRateLimit, async (req, res) => {
  try {
    const username = String(req.body.username || req.body.login || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!username || !password) return res.status(400).json({ error: "Введи ник и пароль" });
    const result = await query("SELECT * FROM users WHERE lower(username)=$1", [username]);
    const u = result.rows[0];
    if (!u || !(await bcrypt.compare(password, u.password_hash))) return res.status(401).json({ error: "Неверный ник или пароль" });
    const user = safeUser(u);
    res.json({ token: jwt.sign(user, JWT_SECRET, { expiresIn: "30d" }), user });
  } catch { res.status(503).json({ error: "База данных недоступна" }); }
});
app.get("/api/me", auth, async (req, res) => {
  try { const r = await query("SELECT id,username,avatar,status,bio,custom_status,banner,preferences FROM users WHERE id=$1", [req.user.id]); if (!r.rows[0]) return res.status(404).json({error:"Аккаунт не найден"}); res.json({user:{...safeUser(r.rows[0]),bio:r.rows[0].bio,custom_status:r.rows[0].custom_status,banner:r.rows[0].banner},preferences:r.rows[0].preferences||{}}); }
  catch { res.status(503).json({error:"База данных недоступна"}); }
});
app.get("/api/users/:id", auth, async (req,res) => {
  try {
    const r=await query("SELECT id,username,avatar,banner,bio,custom_status,status,created_at FROM users WHERE id=$1",[req.params.id]);
    if(!r.rowCount)return res.status(404).json({error:"Пользователь не найден"});
    const profile=r.rows[0];
    const online=Boolean(activeUserSockets.get(String(profile.id))?.size);
    if(!online||profile.status==="invisible")profile.status="offline";
    res.json({profile});
  }catch{res.status(503).json({error:"Не удалось загрузить профиль"});}
});
app.patch("/api/me/profile", auth, async (req,res) => {
  const bio=String(req.body.bio??"").trim();
  const customStatus=String(req.body.custom_status??"").trim();
  const status=String(req.body.status??"online");
  if(bio.length>190||customStatus.length>64)return res.status(400).json({error:"Описание до 190, статус до 64 символов"});
  if(!["online","idle","dnd","invisible"].includes(status))return res.status(400).json({error:"Некорректный статус"});
  try{
    const r=await query("UPDATE users SET bio=$1,custom_status=$2,status=$3 WHERE id=$4 RETURNING id,username,avatar,bio,custom_status,status,banner",[bio,customStatus,status,req.user.id]);
    if(!r.rowCount)return res.status(404).json({error:"Аккаунт не найден"});
    await publishPresence(req.user.id);
    res.json({user:r.rows[0]});
  }catch{res.status(503).json({error:"Не удалось сохранить профиль"});}
});
app.patch("/api/me/preferences", auth, async (req,res) => {
  const allowed={theme:["dark","light"],compact:["true","false"],sounds:["true","false"]};
  const key=String(req.body.key||""),value=String(req.body.value);
  if(!allowed[key]||!allowed[key].includes(value))return res.status(400).json({error:"Неизвестная настройка"});
  try{
    const r=await query("UPDATE users SET preferences=jsonb_set(preferences,ARRAY[$1],to_jsonb($2::text),true) WHERE id=$3 RETURNING preferences",[key,value,req.user.id]);
    res.json({preferences:r.rows[0]?.preferences||{}});
  }catch{res.status(503).json({error:"Не удалось сохранить настройку"});}
});
app.get("/api/search", auth, async (req,res) => {
  const q=String(req.query.q||"").trim().slice(0,80);
  if(q.length<2)return res.status(400).json({error:"Введи минимум 2 символа"});
  try{
    const pattern="%"+q+"%";
    const [messages,users]=await Promise.all([
      query("SELECT m.id,m.content,m.created_at,c.id AS channel_id,c.name AS channel_name,c.community_id,u.username FROM messages m JOIN channels c ON c.id=m.channel_id JOIN memberships mb ON mb.community_id=c.community_id AND mb.user_id=$1 JOIN users u ON u.id=m.user_id WHERE m.content ILIKE $2 ORDER BY m.created_at DESC LIMIT 25",[req.user.id,pattern]),
      query("SELECT id,username,avatar,status FROM users WHERE id<>$1 AND lower(username) LIKE lower($2) ORDER BY username LIMIT 10",[req.user.id,"%"+q+"%"])
    ]);
    res.json({messages:messages.rows,users:users.rows});
  }catch{res.status(503).json({error:"Поиск временно недоступен"});}
});
app.get("/api/communities", auth, async (req,res) => {
  try {
    const r = await query(`SELECT c.id,c.name,c.invite_code,m.role FROM communities c JOIN memberships m ON m.community_id=c.id WHERE m.user_id=$1 ORDER BY c.created_at`, [req.user.id]);
    res.json({communities:r.rows});
  } catch { res.status(503).json({error:"База данных недоступна"}); }
});
app.post("/api/communities", auth, async (req,res) => {
  const name = String(req.body.name || "").trim().slice(0,64);
  if (!name) return res.status(400).json({error:"Укажи название"});
  const client = await pool?.connect().catch(()=>null);
  if (!client) return res.status(503).json({error:"База данных ещё не подключена"});
  try {
    await client.query("BEGIN");
    const code = require("crypto").randomBytes(5).toString("hex");
    const c = await client.query("INSERT INTO communities(name,owner_id,invite_code) VALUES($1,$2,$3) RETURNING *",[name,req.user.id,code]);
    await client.query("INSERT INTO memberships(user_id,community_id,role) VALUES($1,$2,'owner')",[req.user.id,c.rows[0].id]);
    const ch = await client.query("INSERT INTO channels(community_id,name,kind) VALUES($1,'общий','text') RETURNING *",[c.rows[0].id]);
    await client.query("COMMIT");
    res.status(201).json({community:c.rows[0],channel:ch.rows[0]});
  } catch { await client.query("ROLLBACK"); res.status(500).json({error:"Не удалось создать сообщество"}); }
  finally { client.release(); }
});
app.post("/api/communities/join", auth, async (req,res) => {
  const code = String(req.body.code || "").trim();
  try {
    const c = await query("SELECT * FROM communities WHERE invite_code=$1",[code]);
    if (!c.rows[0]) return res.status(404).json({error:"Приглашение не найдено"});
    await query("INSERT INTO memberships(user_id,community_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[req.user.id,c.rows[0].id]);
    res.json({community:c.rows[0]});
  } catch { res.status(503).json({error:"База данных недоступна"}); }
});
app.get("/api/communities/:id/channels", auth, async (req,res) => {
  try {
    const m = await query("SELECT 1 FROM memberships WHERE user_id=$1 AND community_id=$2",[req.user.id,req.params.id]);
    if (!m.rowCount) return res.status(403).json({error:"Нет доступа"});
    const r = await query("SELECT id,name,kind FROM channels WHERE community_id=$1 ORDER BY id",[req.params.id]);
    res.json({channels:r.rows});
  } catch { res.status(503).json({error:"База данных недоступна"}); }
});
app.post("/api/communities/:id/channels", auth, async (req,res) => {
  const name=String(req.body.name||"").trim();
  if(!name||name.length>48) return res.status(400).json({error:"Название канала должно быть от 1 до 48 символов"});
  if(!/^[\p{L}\p{N}_-]+$/u.test(name)) return res.status(400).json({error:"Используй буквы, цифры, дефис или подчёркивание"});
  try {
    const membership=await query("SELECT role FROM memberships WHERE user_id=$1 AND community_id=$2",[req.user.id,req.params.id]);
    if(!membership.rowCount) return res.status(403).json({error:"Нет доступа к сообществу"});
    if(membership.rows[0].role!=="owner" && membership.rows[0].role!=="admin" && membership.rows[0].role!=="moderator") return res.status(403).json({error:"Создавать каналы могут только владелец и модераторы"});
    const created=await query("INSERT INTO channels(community_id,name,kind) VALUES($1,$2,'text') RETURNING id,name,kind",[req.params.id,name]);
    res.status(201).json({channel:created.rows[0]});
  } catch { res.status(503).json({error:"Не удалось создать канал"}); }
});

app.get("/api/channels/:id/messages", auth, async (req,res) => {
  try {
    const access = await query("SELECT 1 FROM memberships m JOIN channels c ON c.community_id=m.community_id WHERE m.user_id=$1 AND c.id=$2",[req.user.id,req.params.id]);
    if (!access.rowCount) return res.status(403).json({error:"Нет доступа"});
    const r = await query("SELECT m.id,m.content,m.created_at,m.edited_at,m.reply_to,u.id AS user_id,u.username,u.avatar,ru.username AS reply_username,rm.content AS reply_content FROM messages m JOIN users u ON u.id=m.user_id LEFT JOIN messages rm ON rm.id=m.reply_to LEFT JOIN users ru ON ru.id=rm.user_id WHERE m.channel_id=$1 ORDER BY m.created_at DESC LIMIT 60",[req.params.id]);
    const messages=r.rows.reverse();
    const ids=messages.map(m=>m.id);
    if(ids.length){
      const reactions=await query("SELECT mr.message_id,mr.emoji,COUNT(*)::int AS count,BOOL_OR(mr.user_id=$2) AS reacted,COALESCE(json_agg(json_build_object('id',u.id,'username',u.username) ORDER BY u.username),'[]'::json) AS users FROM message_reactions mr JOIN users u ON u.id=mr.user_id WHERE mr.message_id=ANY($1::bigint[]) GROUP BY mr.message_id,mr.emoji ORDER BY mr.emoji",[ids,req.user.id]);
      for(const m of messages)m.reactions=reactions.rows.filter(x=>String(x.message_id)===String(m.id));
    }
    res.json({messages});
  } catch { res.status(503).json({error:"База данных недоступна"}); }
});
app.post("/api/channels/:id/messages", auth, async (req,res) => {
  const content = String(req.body.content || "").trim();
  const replyTo=req.body.reply_to?String(req.body.reply_to):null;
  if (!content || content.length > 2000) return res.status(400).json({error:"Сообщение должно быть от 1 до 2000 символов"});
  try {
    const access = await query("SELECT c.community_id FROM channels c JOIN memberships m ON m.community_id=c.community_id WHERE c.id=$1 AND m.user_id=$2",[req.params.id,req.user.id]);
    if (!access.rowCount) return res.status(403).json({error:"Нет доступа"});
    if(replyTo){const parent=await query("SELECT id FROM messages WHERE id=$1 AND channel_id=$2",[replyTo,req.params.id]);if(!parent.rowCount)return res.status(400).json({error:"Сообщение для ответа не найдено"})}
    const r = await query("INSERT INTO messages(channel_id,user_id,content,reply_to) VALUES($1,$2,$3,$4) RETURNING id,channel_id,content,created_at,reply_to",[req.params.id,req.user.id,content,replyTo]);
    const msg = {...r.rows[0],user:{id:req.user.id,username:req.user.username}};
    if(replyTo){const parent=await query("SELECT m.content,u.username FROM messages m JOIN users u ON u.id=m.user_id WHERE m.id=$1",[replyTo]);if(parent.rowCount){msg.reply_content=parent.rows[0].content;msg.reply_username=parent.rows[0].username}}
    io.to("channel:"+req.params.id).emit("message:new",msg);
    res.status(201).json({message:msg});
  } catch { res.status(503).json({error:"Не удалось отправить сообщение"}); }
});


app.patch("/api/channels/:channelId/messages/:messageId", auth, async (req,res) => {
  const content=String(req.body.content||"").trim();
  if(!content||content.length>2000)return res.status(400).json({error:"Сообщение должно быть от 1 до 2000 символов"});
  try{
    const access=await query("SELECT m.user_id,mb.role FROM messages m JOIN channels c ON c.id=m.channel_id JOIN memberships mb ON mb.community_id=c.community_id AND mb.user_id=$3 WHERE m.id=$1 AND m.channel_id=$2",[req.params.messageId,req.params.channelId,req.user.id]);
    if(!access.rowCount)return res.status(404).json({error:"Сообщение не найдено"});
    const owner=String(access.rows[0].user_id)===String(req.user.id);
    if(!owner&&!["owner","admin","moderator"].includes(access.rows[0].role))return res.status(403).json({error:"Недостаточно прав"});
    const updated=await query("UPDATE messages SET content=$1,edited_at=NOW() WHERE id=$2 AND channel_id=$3 RETURNING id,channel_id,content,created_at,edited_at,user_id",[content,req.params.messageId,req.params.channelId]);
    const message={...updated.rows[0],user_id:String(updated.rows[0].user_id)};
    io.to("channel:"+req.params.channelId).emit("message:updated",message);
    res.json({message});
  }catch{res.status(503).json({error:"Не удалось изменить сообщение"});}
});
app.delete("/api/channels/:channelId/messages/:messageId", auth, async (req,res) => {
  try{
    const access=await query("SELECT m.user_id,mb.role FROM messages m JOIN channels c ON c.id=m.channel_id JOIN memberships mb ON mb.community_id=c.community_id AND mb.user_id=$3 WHERE m.id=$1 AND m.channel_id=$2",[req.params.messageId,req.params.channelId,req.user.id]);
    if(!access.rowCount)return res.status(404).json({error:"Сообщение не найдено"});
    const owner=String(access.rows[0].user_id)===String(req.user.id);
    if(!owner&&!["owner","admin","moderator"].includes(access.rows[0].role))return res.status(403).json({error:"Недостаточно прав"});
    await query("DELETE FROM messages WHERE id=$1 AND channel_id=$2",[req.params.messageId,req.params.channelId]);
    io.to("channel:"+req.params.channelId).emit("message:deleted",{id:String(req.params.messageId),channel_id:String(req.params.channelId)});
    res.json({deleted:true});
  }catch{res.status(503).json({error:"Не удалось удалить сообщение"});}
});
app.post("/api/channels/:channelId/messages/:messageId/reactions", auth, async (req,res) => {
  const emoji=String(req.body.emoji||"").trim();
  if(!emoji||Array.from(emoji).length>8||/[\u0000-\u001f]/u.test(emoji))return res.status(400).json({error:"Некорректная реакция"});
  try{
    const access=await query("SELECT 1 FROM messages m JOIN channels c ON c.id=m.channel_id JOIN memberships mb ON mb.community_id=c.community_id WHERE m.id=$1 AND m.channel_id=$2 AND mb.user_id=$3",[req.params.messageId,req.params.channelId,req.user.id]);
    if(!access.rowCount)return res.status(404).json({error:"Сообщение не найдено"});
    const existing=await query("DELETE FROM message_reactions WHERE message_id=$1 AND user_id=$2 AND emoji=$3 RETURNING id",[req.params.messageId,req.user.id,emoji]);
    if(!existing.rowCount)await query("INSERT INTO message_reactions(message_id,user_id,emoji) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",[req.params.messageId,req.user.id,emoji]);
    const reactions=await query("SELECT mr.emoji,COUNT(*)::int AS count,BOOL_OR(mr.user_id=$2) AS reacted,COALESCE(json_agg(json_build_object('id',u.id,'username',u.username) ORDER BY u.username),'[]'::json) AS users FROM message_reactions mr JOIN users u ON u.id=mr.user_id WHERE mr.message_id=$1 GROUP BY mr.emoji ORDER BY mr.emoji",[req.params.messageId,req.user.id]);
    const payload={id:String(req.params.messageId),channel_id:String(req.params.channelId),reactions:reactions.rows};
    io.to("channel:"+req.params.channelId).emit("message:reactions",payload);
    res.json({reactions:reactions.rows});
  }catch{res.status(503).json({error:"Не удалось сохранить реакцию"});}
});

app.get("/api/friends", auth, async (req,res) => {
  try {
    const [friends, incoming, outgoing] = await Promise.all([
      query(`SELECT u.id,u.username,u.avatar,u.status FROM friend_requests f JOIN users u ON u.id=CASE WHEN f.requester_id=$1 THEN f.recipient_id ELSE f.requester_id END WHERE (f.requester_id=$1 OR f.recipient_id=$1) AND f.status='accepted' ORDER BY lower(u.username)`,[req.user.id]),
      query(`SELECT f.id,u.id AS user_id,u.username,u.avatar FROM friend_requests f JOIN users u ON u.id=f.requester_id WHERE f.recipient_id=$1 AND f.status='pending' ORDER BY f.created_at DESC`,[req.user.id]),
      query(`SELECT f.id,u.id AS user_id,u.username,u.avatar FROM friend_requests f JOIN users u ON u.id=f.recipient_id WHERE f.requester_id=$1 AND f.status='pending' ORDER BY f.created_at DESC`,[req.user.id])
    ]);
    const visibleFriends=friends.rows.map(f=>({ ...f, status: activeUserSockets.get(String(f.id))?.size && f.status!=="invisible" ? f.status : "offline" }));
    res.json({friends:visibleFriends,incoming:incoming.rows,outgoing:outgoing.rows});
  } catch { res.status(503).json({error:"Не удалось загрузить друзей"}); }
});
app.post("/api/friends/request", auth, async (req,res) => {
  const username=String(req.body.username||"").trim().toLowerCase();
  if(!username) return res.status(400).json({error:"Введи ник друга"});
  try {
    const target=await query("SELECT id,username FROM users WHERE lower(username)=$1",[username]);
    if(!target.rowCount) return res.status(404).json({error:"Пользователь не найден"});
    const id=target.rows[0].id;
    if(String(id)===String(req.user.id)) return res.status(400).json({error:"Нельзя добавить самого себя"});
    const existing=await query("SELECT id,status,requester_id FROM friend_requests WHERE (requester_id=$1 AND recipient_id=$2) OR (requester_id=$2 AND recipient_id=$1) ORDER BY id DESC LIMIT 1",[req.user.id,id]);
    if(existing.rowCount && existing.rows[0].status==="accepted") return res.status(409).json({error:"Вы уже друзья"});
    if(existing.rowCount && existing.rows[0].status==="pending") {
      if(String(existing.rows[0].requester_id)===String(id)) {
        await query("UPDATE friend_requests SET status='accepted' WHERE id=$1",[existing.rows[0].id]);
        return res.json({message:"Заявка принята",accepted:true});
      }
      return res.status(409).json({error:"Заявка уже отправлена"});
    }
    await query("INSERT INTO friend_requests(requester_id,recipient_id) VALUES($1,$2)",[req.user.id,id]);
    res.status(201).json({message:"Заявка отправлена"});
  } catch { res.status(503).json({error:"Не удалось отправить заявку"}); }
});
app.post("/api/friends/:id/accept", auth, async (req,res) => {
  try {
    const r=await query("UPDATE friend_requests SET status='accepted' WHERE id=$1 AND recipient_id=$2 AND status='pending' RETURNING id",[req.params.id,req.user.id]);
    if(!r.rowCount) return res.status(404).json({error:"Заявка не найдена"});
    res.json({ok:true});
  } catch { res.status(503).json({error:"Не удалось принять заявку"}); }
});
app.get("/api/dms/:userId", auth, async (req,res) => {
  try {
    const f=await query("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((requester_id=$1 AND recipient_id=$2) OR (requester_id=$2 AND recipient_id=$1))",[req.user.id,req.params.userId]);
    if(!f.rowCount) return res.status(403).json({error:"Личные сообщения доступны только друзьям"});
    const r=await query(`SELECT m.id,m.content,m.created_at,m.sender_id,u.username FROM dm_messages m JOIN users u ON u.id=m.sender_id WHERE (m.sender_id=$1 AND m.recipient_id=$2) OR (m.sender_id=$2 AND m.recipient_id=$1) ORDER BY m.created_at DESC LIMIT 100`,[req.user.id,req.params.userId]);
    res.json({messages:r.rows.reverse()});
  } catch { res.status(503).json({error:"Не удалось загрузить переписку"}); }
});
app.post("/api/dms/:userId", auth, async (req,res) => {
  const content=String(req.body.content||"").trim();
  if(!content||content.length>2000) return res.status(400).json({error:"Сообщение должно быть от 1 до 2000 символов"});
  try {
    const f=await query("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((requester_id=$1 AND recipient_id=$2) OR (requester_id=$2 AND recipient_id=$1))",[req.user.id,req.params.userId]);
    if(!f.rowCount) return res.status(403).json({error:"Сначала добавь пользователя в друзья"});
    const r=await query("INSERT INTO dm_messages(sender_id,recipient_id,content) VALUES($1,$2,$3) RETURNING id,content,created_at,sender_id",[req.user.id,req.params.userId,content]);
    const msg={...r.rows[0],username:req.user.username};
    io.to("user:"+req.params.userId).emit("dm:new",msg);
    res.status(201).json({message:msg});
  } catch { res.status(503).json({error:"Не удалось отправить сообщение"}); }
});


app.get("/api/communities/:id/voice-rooms", auth, async (req,res) => {
  try {
    const member=await query("SELECT 1 FROM memberships WHERE community_id=$1 AND user_id=$2",[req.params.id,req.user.id]);
    if(!member.rowCount) return res.status(403).json({error:"Нет доступа"});
    const rooms=await query("SELECT id,name FROM voice_rooms WHERE community_id=$1 ORDER BY id",[req.params.id]);
    res.json({rooms:rooms.rows});
  } catch { res.status(503).json({error:"Не удалось загрузить голосовые комнаты"}); }
});
app.post("/api/communities/:id/voice-rooms", auth, async (req,res) => {
  const name=String(req.body.name||"").trim().slice(0,48);
  if(!name) return res.status(400).json({error:"Укажи название комнаты"});
  try {
    const member=await query("SELECT 1 FROM memberships WHERE community_id=$1 AND user_id=$2",[req.params.id,req.user.id]);
    if(!member.rowCount) return res.status(403).json({error:"Нет доступа"});
    const r=await query("INSERT INTO voice_rooms(community_id,name,created_by) VALUES($1,$2,$3) RETURNING id,name",[req.params.id,name,req.user.id]);
    res.status(201).json({room:r.rows[0]});
  } catch { res.status(503).json({error:"Не удалось создать комнату"}); }
});

app.get("/api/voice/token/:roomId", auth, async (req,res) => {
  const keyId=process.env.METERED_KEY_ID;
  const secret=process.env.METERED_SECRET;
  if(!keyId||!secret) return res.status(503).json({error:"Metered не настроен на сервере"});
  try {
    const room=await query("SELECT r.id,r.community_id FROM voice_rooms r JOIN memberships m ON m.community_id=r.community_id WHERE r.id=$1 AND m.user_id=$2",[req.params.roomId,req.user.id]);
    if(!room.rowCount) return res.status(403).json({error:"Нет доступа к голосовой комнате"});
    const channel="zuno-voice-room-"+String(room.rows[0].id);
    const token=jwt.sign({
      sub:String(req.user.id),
      channels:[channel],
      permissions:["publish","subscribe","presence","send"],
      peerMetadata:{username:req.user.username,avatarUrl:req.user.avatar||null},
      exp:Math.floor(Date.now()/1000)+3600
    },secret,{algorithm:"HS256",header:{alg:"HS256",kid:keyId}});
    res.json({token,channel});
  } catch(e) {
    console.error("Metered token error:",e.message);
    res.status(503).json({error:"Не удалось подготовить подключение к голосовой комнате"});
  }
});

io.use((socket,next) => {
  try { socket.user = jwt.verify(socket.handshake.auth?.token || "", JWT_SECRET); next(); }
  catch { next(new Error("unauthorized")); }
});
const activeCalls = new Map();
function callForSocket(socketId) {
  for (const [id, call] of activeCalls) {
    if (call.callerSocketId === socketId || call.calleeSocketId === socketId) return [id, call];
  }
  return null;
}
io.on("connection", socket => {
  const connectedUserId = String(socket.user.id);
  if (!activeUserSockets.has(connectedUserId)) activeUserSockets.set(connectedUserId, new Set());
  activeUserSockets.get(connectedUserId).add(socket.id);
  socket.join("user:"+socket.user.id);
  (async () => {
    const friends = await query("SELECT u.id,u.status FROM friend_requests f JOIN users u ON u.id=CASE WHEN f.requester_id=$1 THEN f.recipient_id ELSE f.requester_id END WHERE f.status='accepted' AND (f.requester_id=$1 OR f.recipient_id=$1)", [connectedUserId]);
    socket.emit("presence:list", { users: friends.rows.map(f => ({ userId: String(f.id), status: activeUserSockets.get(String(f.id))?.size && f.status !== "invisible" ? f.status : "offline" })) });
    await publishPresence(connectedUserId);
  })().catch(() => {});
  socket.on("dm:send",()=>{});
  socket.on("channel:join", async channelId => {
    try {
      const r = await query("SELECT 1 FROM channels c JOIN memberships m ON m.community_id=c.community_id WHERE c.id=$1 AND m.user_id=$2",[channelId,socket.user.id]);
      if (r.rowCount) socket.join("channel:"+channelId);
    } catch {}
  });
  socket.on("channel:leave", channelId => { if(channelId) socket.leave("channel:"+String(channelId)); });
  socket.on("typing:start", async ({channelId,toUserId}={}) => {
    if (channelId) {
      const room = "channel:"+String(channelId);
      if (!socket.rooms.has(room)) return;
      socket.to(room).emit("typing:update", { channelId:String(channelId), userId:connectedUserId, username:socket.user.username, typing:true });
      return;
    }
    if (toUserId) {
      try {
        const f=await query("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((requester_id=$1 AND recipient_id=$2) OR (requester_id=$2 AND recipient_id=$1))",[connectedUserId,toUserId]);
        if(f.rowCount)io.to("user:"+toUserId).emit("typing:update",{fromUserId:connectedUserId,username:socket.user.username,typing:true});
      } catch {}
    }
  });
  socket.on("typing:stop", async ({channelId,toUserId}={}) => {
    if (channelId) {
      const room = "channel:"+String(channelId);
      if (!socket.rooms.has(room)) return;
      socket.to(room).emit("typing:update", { channelId:String(channelId), userId:connectedUserId, username:socket.user.username, typing:false });
      return;
    }
    if (toUserId) {
      try {
        const f=await query("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((requester_id=$1 AND recipient_id=$2) OR (requester_id=$2 AND recipient_id=$1))",[connectedUserId,toUserId]);
        if(f.rowCount)io.to("user:"+toUserId).emit("typing:update",{fromUserId:connectedUserId,username:socket.user.username,typing:false});
      } catch {}
    }
  });

  socket.on("voice:join", async ({roomId}={}) => {
    try {
      if(socket.data.voiceRoom) socket.leave("voice:"+socket.data.voiceRoom);
      const access=await query("SELECT r.id,r.community_id,r.name FROM voice_rooms r JOIN memberships m ON m.community_id=r.community_id WHERE r.id=$1 AND m.user_id=$2",[roomId,socket.user.id]);
      if(!access.rowCount) return socket.emit("voice:error",{message:"Нет доступа к комнате"});
      const room=String(roomId), roomKey="voice:"+room;
      const peers=(await io.in(roomKey).fetchSockets()).map(x=>({socketId:x.id,userId:String(x.user.id),username:x.user.username}));
      if(peers.length>=10) return socket.emit("voice:error",{message:"Комната заполнена — максимум 10 участников"});
      socket.data.voiceRoom=room;
      socket.join(roomKey);
      socket.emit("voice:members",{roomId:room,members:peers});
      socket.to(roomKey).emit("voice:user-joined",{socketId:socket.id,userId:String(socket.user.id),username:socket.user.username});
    } catch { socket.emit("voice:error",{message:"Не удалось подключиться к комнате"}); }
  });
  socket.on("voice:leave", () => {
    const room=socket.data.voiceRoom;
    if(!room) return;
    socket.to("voice:"+room).emit("voice:user-left",{socketId:socket.id});
    socket.leave("voice:"+room);delete socket.data.voiceRoom;
  });
  socket.on("voice:signal", ({toSocketId,payload}={}) => {
    const room=socket.data.voiceRoom;
    if(!room||!toSocketId||!payload) return;
    const target=io.sockets.sockets.get(toSocketId);
    if(target?.data.voiceRoom===room) target.emit("voice:signal",{fromSocketId:socket.id,payload});
  });
  socket.on("call:invite", async ({ toUserId, mode }) => {
    try {
      if (!toUserId || String(toUserId) === String(socket.user.id) || !["audio","video"].includes(mode)) return socket.emit("call:error",{message:"Некорректный вызов"});
      if (callForSocket(socket.id)) return socket.emit("call:error",{message:"Ты уже участвуешь в звонке"});
      const friendship = await query("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((requester_id=$1 AND recipient_id=$2) OR (requester_id=$2 AND recipient_id=$1))",[socket.user.id,toUserId]);
      if (!friendship.rowCount) return socket.emit("call:error",{message:"Звонить можно только друзьям"});
      const targets = await io.in("user:"+toUserId).fetchSockets();
      const target = targets.find(s => !callForSocket(s.id));
      if (!target) return socket.emit("call:error",{message:"Друг сейчас не в сети или занят"});
      const callId = require("crypto").randomBytes(12).toString("hex");
      const call = { callerSocketId:socket.id, callerUserId:String(socket.user.id), calleeSocketId:target.id, calleeUserId:String(toUserId), mode };
      activeCalls.set(callId,call);
      target.emit("call:incoming",{callId,mode,from:{id:socket.user.id,username:socket.user.username}});
      socket.emit("call:ringing",{callId,mode,toUserId});
    } catch { socket.emit("call:error",{message:"Не удалось начать звонок"}); }
  });
  socket.on("call:accept", ({callId}) => {
    const call=activeCalls.get(callId);
    if(!call || call.calleeSocketId!==socket.id) return;
    call.accepted=true;
    socket.emit("call:accepted",{callId,role:"callee",mode:call.mode});
    io.to(call.callerSocketId).emit("call:accepted",{callId,role:"caller",mode:call.mode});
  });
  socket.on("call:signal", ({callId,payload}) => {
    const call=activeCalls.get(callId);
    if(!call || !call.accepted) return;
    const peer=call.callerSocketId===socket.id?call.calleeSocketId:call.calleeSocketId===socket.id?call.callerSocketId:null;
    if(peer) io.to(peer).emit("call:signal",{callId,payload});
  });
  socket.on("call:reject", ({callId}) => {
    const call=activeCalls.get(callId);
    if(!call || call.calleeSocketId!==socket.id) return;
    io.to(call.callerSocketId).emit("call:rejected",{callId});
    activeCalls.delete(callId);
  });
  socket.on("call:end", ({callId}) => {
    const call=activeCalls.get(callId);
    if(!call || (call.callerSocketId!==socket.id && call.calleeSocketId!==socket.id)) return;
    const peer=call.callerSocketId===socket.id?call.calleeSocketId:call.callerSocketId;
    io.to(peer).emit("call:ended",{callId});
    activeCalls.delete(callId);
  });
  socket.on("disconnect", () => {
    const sockets=activeUserSockets.get(connectedUserId);
    if(sockets){sockets.delete(socket.id);if(!sockets.size){activeUserSockets.delete(connectedUserId);publishPresence(connectedUserId);}}
    if(socket.data.voiceRoom) io.to("voice:"+socket.data.voiceRoom).emit("voice:user-left",{socketId:socket.id});
    const active=callForSocket(socket.id);
    if(active){const [id,call]=active;const peer=call.callerSocketId===socket.id?call.calleeSocketId:call.callerSocketId;io.to(peer).emit("call:ended",{callId:id});activeCalls.delete(id);}
  });
});

app.get("*", (_req,res) => res.sendFile(path.join(__dirname,"public","index.html")));
initDb().then(()=>console.log("ZUNO database initialized")).catch(e=>console.error("Database init failed:",e.message));
server.listen(PORT,"0.0.0.0",()=>console.log("ZUNO listening on "+PORT));
