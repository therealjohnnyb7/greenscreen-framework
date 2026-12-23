# Green Screen

Build vertical videos from talking-head clips, backgrounds, music and captions. The browser editor and CLI share a project API. A Cloudflare Worker stores project data in D1 and media in R2. A separate Python process prepares uploads and renders MP4s with FFmpeg.

## Start the editor locally

Use Node.js 24 or 26 and npm. No Cloudflare login or AI key is required. Run from the repository root.

```sh
cd web
npm ci
npm run setup
npm run dev
```

Open [the local editor](http://127.0.0.1:8787). Sign in as **admin** with the generated ADMIN_PASSWORD from `web/.dev.vars`. Open the file locally and keep its contents private. Setup also creates two local tokens in `web/.local/`, synthesizes sound effects, builds the browser app and initializes local D1. Running setup again preserves credentials and projects.

In another terminal, run `cd web && npm run smoke && npm test`. The smoke test checks authentication without creating projects. Rebuild with `npm run build` after frontend changes. Keep the dev server on loopback.

## Start rendering

Uploads wait in the queue until a render node is running. Use Linux with Python 3.12 and FFmpeg with ffprobe. An NVIDIA GPU is recommended for video. From the repository root in another terminal, run the following after reading the [render guide](render/README.md) for downloads and system requirements.

```sh
export GS_URL=http://127.0.0.1:8787
export GS_WORKER_TOKEN_FILE="$PWD/web/.local/worker.token"
export GS_SFX="$PWD/web/public/sfx"
export GS_WORKER_NAME=local-render
./render/setup.sh
./render/run.sh test
./render/run.sh
```

For a first test, upload a still image, make a scene with that background and export a preview. A still works without downloading the talking-head models. First-time video jobs may download models. Keep the render terminal running.

See [AGENTS.md](AGENTS.md) for a repeatable preview test, deployment, credential rotation and optional integrations.

## Third-party code

The render node includes [IFNet](render/ifnet.py) adapted from ComfyUI with standard PyTorch layers. Its [GPL v3 notice](render/GPL-3.0.txt) is included. Check the terms for any model weights or fonts you add.

## Fonts, sounds and optional tools

The editor looks for DM Sans SemiBold, TikTok Sans SemiBold and Instagram Sans Medium on the computer running the browser. The browser falls back to system fonts. The renderer falls back to Pillow. Text widths can differ. For matching captions install the same licensed faces locally and put the corresponding files in the render node's GS_FONTS directory using the filenames in `render/compose.py`. No fonts are bundled.

Building the web app generates 21 synthetic sound effects in `web/public/sfx`. To supply your own, use the filenames and timings in `sfx.json`. The build preserves existing WAVs. Copy the complete directory to GS_SFX if the renderer runs elsewhere.

Projects, Library and API & CLI work without provider keys. Writing and variations use Ollama Cloud, video planning uses VidLab, and creating hooks uses both. Publishing and similarity checks require compatible external services. See [the agent guide](AGENTS.md#optional-services-and-customization) for the corresponding settings.
