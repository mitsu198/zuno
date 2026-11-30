require("dotenv").config();
const express = require("express");
const http = require("http");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const { Server } = require("socket.io");
const cors = require("cors");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true, credentials: true } });
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || "dev-only-change-this-secret";
const pool = process.env.DATABASE_URL ? new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false }
}) : null;

app.use(cors());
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
      email VARCHAR(255) UNIQUE NOT NULL, password_hash TEXT NOT NULL,
      avatar TEXT, status VARCHAR(16) NOT NULL DEFAULT 'online',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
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
  `);
}
function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: "Нужно войти в аккаунт" }); }
}
const safeUser = u => ({ id: u.id, username: u.username, avatar: u.avatar || null, status: u.status || "online" });

app.get("/api/health", async (_req, res) => {
  let database = "not-configured";
  if (pool) { try { await query("SELECT 1"); database = "connected"; } catch { database = "error"; } }
  res.json({ ok: true, app: "ZUNO", database });
});
app.post("/api/auth/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) return res.status(400).json({ error: "Ник: 3–24 символа, латиница, цифры и _" });
    if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: "Проверь email" });
    if (password.length < 8) return res.status(400).json({ error: "Пароль должен быть не короче 8 символов" });
    const hash = await bcrypt.hash(password, 12);
    const result = await query("INSERT INTO users(username,email,password_hash) VALUES($1,$2,$3) RETURNING id,username,avatar,status", [username,email,hash]);
    const user = safeUser(result.rows[0]);
    const token = jwt.sign(user, JWT_SECRET, { expiresIn: "30d" });
    res.status(201).json({ token, user });
  } catch (e) {
    if (e.code === "23505") return res.status(409).json({ error: "Такой ник или email уже занят" });
    res.status(503).json({ error: e.message === "DATABASE_NOT_CONFIGURED" ? "База данных ещё не подключена" : "Не удалось создать аккаунт" });
  }
});
app.post("/api/auth/login", async (req, res) => {
  try {
    const login = String(req.body.login || "").trim().toLowerCase();
    const result = await query("SELECT * FROM users WHERE lower(email)=$1 OR lower(username)=$1", [login]);
    const u = result.rows[0];
    if (!u || !(await bcrypt.compare(String(req.body.password || ""), u.password_hash))) return res.status(401).json({ error: "Неверный логин или пароль" });
    const user = safeUser(u);
    res.json({ token: jwt.sign(user, JWT_SECRET, { expiresIn: "30d" }), user });
  } catch { res.status(503).json({ error: "База данных ещё не подключена" }); }
});
app.get("/api/me", auth, async (req, res) => {
  try { const r = await query("SELECT id,username,avatar,status FROM users WHERE id=$1", [req.user.id]); if (!r.rows[0]) return res.status(404).json({error:"Аккаунт не найден"}); res.json({user:safeUser(r.rows[0])}); }
  catch { res.status(503).json({error:"База данных недоступна"}); }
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
app.get("/api/channels/:id/messages", auth, async (req,res) => {
  try {
    const access = await query("SELECT 1 FROM memberships m JOIN channels c ON c.community_id=m.community_id WHERE m.user_id=$1 AND c.id=$2",[req.user.id,req.params.id]);
    if (!access.rowCount) return res.status(403).json({error:"Нет доступа"});
    const r = await query(`SELECT m.id,m.content,m.created_at,u.id AS user_id,u.username,u.avatar FROM messages m JOIN users u ON u.id=m.user_id WHERE m.channel_id=$1 ORDER BY m.created_at DESC LIMIT 60`,[req.params.id]);
    res.json({messages:r.rows.reverse()});
  } catch { res.status(503).json({error:"База данных недоступна"}); }
});
app.post("/api/channels/:id/messages", auth, async (req,res) => {
  const content = String(req.body.content || "").trim();
  if (!content || content.length > 2000) return res.status(400).json({error:"Сообщение должно быть от 1 до 2000 символов"});
  try {
    const access = await query("SELECT c.community_id FROM channels c JOIN memberships m ON m.community_id=c.community_id WHERE c.id=$1 AND m.user_id=$2",[req.params.id,req.user.id]);
    if (!access.rowCount) return res.status(403).json({error:"Нет доступа"});
    const r = await query("INSERT INTO messages(channel_id,user_id,content) VALUES($1,$2,$3) RETURNING id,channel_id,content,created_at",[req.params.id,req.user.id,content]);
    const msg = {...r.rows[0],user:{id:req.user.id,username:req.user.username}};
    io.to("channel:"+req.params.id).emit("message:new",msg);
    res.status(201).json({message:msg});
  } catch { res.status(503).json({error:"Не удалось отправить сообщение"}); }
});

io.use((socket,next) => {
  try { socket.user = jwt.verify(socket.handshake.auth?.token || "", JWT_SECRET); next(); }
  catch { next(new Error("unauthorized")); }
});
io.on("connection", socket => {
  socket.on("channel:join", async channelId => {
    try {
      const r = await query("SELECT 1 FROM channels c JOIN memberships m ON m.community_id=c.community_id WHERE c.id=$1 AND m.user_id=$2",[channelId,socket.user.id]);
      if (r.rowCount) socket.join("channel:"+channelId);
    } catch {}
  });
  socket.on("voice:signal", ({room,to,payload}) => {
    if (typeof to === "string" && room) socket.to(to).emit("voice:signal",{from:socket.id,payload,room});
  });
});

app.get("*", (_req,res) => res.sendFile(path.join(__dirname,"public","index.html")));
initDb().then(()=>console.log("ZUNO database initialized")).catch(e=>console.error("Database init failed:",e.message));
server.listen(PORT,"0.0.0.0",()=>console.log("ZUNO listening on "+PORT));
