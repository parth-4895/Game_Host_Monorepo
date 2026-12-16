# Tic-Tac-Toe (WebSockets + Normal Memory + Docker Redis & PostgreSQL)

A simple authoritative 2-player Tic-Tac-Toe example running strictly over **WebSockets** using `@game-portal/dev-kit`.

## 1. Normal In-Memory Mode (No Docker / DB Needed)
```bash
# Automated match script
node examples/tic-tac-toe/run-normal.mjs

# Interactive Dashboard (default)
npx console-game dev examples/tic-tac-toe

# Interactive 2-player browser panes
npx console-game dev examples/tic-tac-toe --panes
```

## 2. Docker Redis + PostgreSQL Mode
```bash
docker compose -f examples/tic-tac-toe/docker-compose.yml up -d

REDIS_URL=redis://127.0.0.1:6379 \
DATABASE_URL=postgres://gamehost:gamehost_dev_password@127.0.0.1:5432/gamehost_ttt \
node examples/tic-tac-toe/run-redis-postgres.mjs
```

Or run the CLI directly with Postgres + Redis + Settings Dashboard:
```bash
DATABASE_URL=postgres://gamehost:gamehost_dev_password@127.0.0.1:5432/gamehost_ttt \
npx console-game dev examples/tic-tac-toe \
  --store redis \
  --topology split \
  --redis-url redis://127.0.0.1:6379 \
  --db-adapter examples/tic-tac-toe/db/postgres-adapter.mjs \
  --ws-auth-secret my-secret
```
