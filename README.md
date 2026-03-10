# Manager Assistant

Engineering manager task tracker and diary tool. Accessed via SSH tunnel to `viagniho-ld1.linkedin.biz`.

## Running locally (dev)

```bash
npm install
npm run dev   # starts with nodemon on port 3000
# open http://localhost:3000
```

## Deploying to the remote workstation

**One-time setup on `viagniho-ld1`:**
```bash
git clone https://github.com/viagniho_LinkedIn/Managely.git ~/Managely
cd ~/Managely && npm install
mkdir -p ~/Managely/db
```

**Start the server:**
```bash
tmux new-session -d -s managely \
  'PORT=3737 DB_PATH=/home/viagniho/Managely/db/tasks.db node server.js'
```

**Stop the server:**
```bash
tmux kill-session -t managely
```

**Check if running:**
```bash
tmux ls
curl -s http://localhost:3737/api/tasks | head -c 100
```

**Update after pushing changes:**
```bash
cd ~/Managely && git pull
tmux kill-session -t managely
tmux new-session -d -s managely \
  'PORT=3737 DB_PATH=/home/viagniho/Managely/db/tasks.db node server.js'
```

## Teammate onboarding — get /pax in Claude Code

**Step 1:** Install the `/pax` skill (run once):
```bash
bash <(curl -fsSL https://raw.githubusercontent.com/viagniho_LinkedIn/Managely/main/setup-pax.sh)
```

**Step 2:** Before each session, start the SSH tunnel in a terminal and keep it open:
```bash
ssh -L 3737:localhost:3737 viagniho@viagniho-ld1 -N
```

**Step 3:** Use `/pax` from any directory:
```
claude
/pax what is zhju working on?
/pax list all blocked tasks
/pax add weekly update for the OH migration task
```

The tunnel proxies `localhost:3737` → `viagniho-ld1:3737`. Keep it running while using `/pax` or the browser UI at `http://localhost:3737`.

## Project structure

```
Managely/
├── server.js                 — Express API server + SQLite DB + Pengu AI chat
├── package.json              — Node dependencies
├── .gitignore
├── setup-pax.sh              — Teammate one-liner install for /pax
├── README.md
├── public/                   — Web UI (served by server.js)
│   └── index.html            — Board, Gantt, Tracker, Diary views
├── db/                       — SQLite database (gitignored, lives on server)
│   └── tasks.db
└── .claude/
    └── commands/
        ├── pax.md            — /pax skill (teammates install via setup-pax.sh)
        └── ask.md            — /ask skill
```
