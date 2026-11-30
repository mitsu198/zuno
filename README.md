# ZUNO

A community chat app starter: accounts, communities, invite codes, text channels and realtime messaging.

## Local development
1. Install Node.js 20+ and PostgreSQL.
2. Create a PostgreSQL database.
3. Copy `.env.example` to `.env` and set `DATABASE_URL` and `JWT_SECRET`.
4. Run `npm install` and `npm start`.
5. Open http://localhost:3000.

The server creates the required tables on startup. Never use the development JWT secret in production.

## Render
The included `render.yaml` creates a free web service. Add a PostgreSQL database in Render and set `DATABASE_URL` to its internal connection string in the service environment. The service deliberately does not provision a paid database automatically.
