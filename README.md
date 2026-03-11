# 🖥️ BaseClaw Testing Console

Web-based testing UI for the [BaseClaw](https://github.com/AlejandroCasasSimetrik/baseagent) multi-agent system.

## Features

- **Chat interface** with SSE streaming & thinking steps visualization
- **Agent flow graph** — real-time node visualization
- **Inspector panel** — skills, MCPs, memory, RAG, and event timeline
- **Voice I/O** — record & play audio messages + live voice calls
- **HITL panel** — human-in-the-loop request/response
- **Health dashboard** — system status & heartbeat monitoring

## Quick Start

```bash
# Install dependencies
npm install

# Start the console (default: http://localhost:5173)
npm run dev
```

## Configuration

Edit the `BASECLAW_API_URL` in `index.html` to point at your running BaseClaw API:

```html
<script>window.__BASECLAW_API_URL = 'http://localhost:3000';</script>
```

Or set `PORT` environment variable to change the console port:

```bash
PORT=8080 npm run dev
```

## Architecture

This is a standalone static web app (vanilla JS/CSS/HTML) that communicates with the BaseClaw API over:
- **REST** — chat, voice, file upload, tasks, HITL
- **SSE** — inspector events, real-time agent flow
- **WebSocket** — live voice calls

No build step required.
