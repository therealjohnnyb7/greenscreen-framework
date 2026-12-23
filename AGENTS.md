# Green Screen agent guide

Follow the README in order. Use an empty local installation first and confirm the smoke test passes. Keep credentials, uploaded media, caches, downloaded models and local database state out of version control and chat. This starter is for one trusted operator. It has a shared administrator login and no tenant isolation.

## Verify the complete path

After starting the local Worker and Python node, run this from the repository root in a third Bash terminal. It creates a disposable two-second project in the local database. Use a fresh project only for this test.

```sh
export GREENSCREEN_URL=http://127.0.0.1:8787
export GREENSCREEN_TOKEN="$(cat web/.local/agent.token)"
tmp="$(mktemp -d)"
ffmpeg -v error -f lavfi -i testsrc2=size=360x640 -frames:v 1 "$tmp/chart.png"
python3 web/tools/greenscreen.py make "Preview check" --scene "none:$tmp/chart.png:2" --render preview --out "$tmp/proof.mp4"
ffprobe -v error -show_entries stream=codec_name,width,height,duration "$tmp/proof.mp4"
unset GREENSCREEN_TOKEN
```

Expect a 540 × 960 H.264 stream of about two seconds with AAC audio. If queued, check the render node's GS_URL and token file. A 401 usually means missing credentials or an unmatched digest. A 403 can mean the wrong token role. For a failed render run `./render/run.sh doctor` in the node's environment and check available disk space and FFmpeg filters.

## Deploy on Cloudflare Workers

Use the recipient's Cloudflare account. Keep the GPU process on a separate machine. Start in `web/` after local setup. Choose unique names for the Worker, D1 database and R2 bucket. Keep the DB, MEDIA and ASSETS binding names.

```sh
npx wrangler login
npx wrangler whoami
npx wrangler d1 create green-screen-studio
npx wrangler r2 bucket create green-screen-media
```

Edit the existing entries in `wrangler.jsonc` to match. Replace the zero database ID with the new D1 ID. Check the target before running remote commands. The schema is for a fresh database. Use the same Worker name for all secrets and deploys.

```sh
npx wrangler d1 execute DB --remote --file=schema.sql
npm run deploy
npx wrangler secret put ADMIN_PASSWORD
```

The first deploy stays locked until a password is set. Use a fresh random production password of at least 24 characters in the interactive prompt. Save it in the recipient's password manager. Confirm the HTTPS Worker URL challenges anonymous visitors and accepts admin. The one-minute cron handles background work. Leave the R2 bucket private.

## Authorize production clients

Generate each token on the machine that will use it. The CLI writes a private token file and prints only a name and SHA-256 digest. From `web/`, use the commands below for the roles required. Provide the corresponding digest line to each Wrangler prompt. For multiple clients, submit all allowed lines as a comma-separated list. Replacing the list revokes omitted clients.

```sh
python3 tools/greenscreen.py token worker render-one
npx wrangler secret put WORKER_TOKENS
python3 tools/greenscreen.py token agent editor-one
npx wrangler secret put AGENT_TOKENS
```

The files default to `~/.config/greenscreen/worker.token` and `~/.config/greenscreen/agent.token`. The CLI refuses to overwrite an existing file. Use --out with a new path when rotating. Never put the raw tokens in Wrangler. Unset the local GS_WORKER_TOKEN_FILE and GREENSCREEN_TOKEN overrides. Set GS_URL on the render node and GREENSCREEN_URL for the CLI to the new HTTPS origin. Confirm that the recipient can create a project and download a preview. Avoid reusing local credentials.

## Optional services and customization

- AI writing uses Ollama Cloud with `deepseek-v4.1-flash:1214`. Configure the recipient's OLLAMA_API_KEY via Wrangler. VidLab video generation requires VIDLAB_API_KEY and may incur charges. Keep both off until requested.
- Publisher and similarity APIs are optional. Set PUBLISHER_URL and PUBLISHER_API_KEY or SIMILAR_URL and SIMILAR_TOKEN only for compatible services you control. See `web/worker/publisher.ts` and `web/worker/similar.ts` for the expected API. Neither service is bundled.
- Keep browser credentials server-side. Local secrets go in `web/.dev.vars`. Use Wrangler secrets for production. Review which media and scripts a provider receives before enabling it.
- Edit `web/src` for the UI, `web/worker` for API routes and `render` for composition. Keep defaults in `web/src/lib/spec.ts` and `render/compose.py` aligned. Run `npm test` and `npm run build` from web, then the Python tests and preview check after changing formats.
- Sound samples are generated at build time. Set GS_SFX to the generated directory or copy it to the render machine. Provide your own licensed fonts if exact text layout matters. The starter includes no personal media, prebuilt projects or account credentials.
