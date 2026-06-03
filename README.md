# Easy Remove Watermark Skill

A Codex skill and local CLI for removing supported visible Gemini image watermarks, Gemini logos, and star overlays from authorized local image files.

Official website:

- https://easyremovewatermark.com/

This project is intended for images you own or are authorized to edit. It is not a general-purpose remover for third-party watermarks, copyright notices, signatures, or provenance marks.

## What It Includes

- `SKILL.md`: Codex skill instructions.
- `scripts/run.mjs`: CLI entry point.
- `src/core`: watermark detection and removal logic.
- `src/sdk`: Node/image-data APIs used by the CLI.
- `agents/openai.yaml`: Codex UI metadata.

## Install

```bash
npm install
```

## CLI Usage

Single image:

```bash
node scripts/run.mjs remove input.png --output output.png --json
```

Directory:

```bash
node scripts/run.mjs remove ./input-images --out-dir ./output-images --json
```

Use `--overwrite` when replacing an existing output file.

## Codex Skill Usage

Install or copy this folder as a Codex skill, then ask Codex to use `$easy-remove-watermark` on a local Gemini-generated image.

Example prompt:

```text
Use $easy-remove-watermark to remove the Gemini watermark from /path/to/input.png and save the result beside it.
```

## Public Release Checklist

1. Keep `LICENSE`, `SKILL.md`, `agents/openai.yaml`, `package.json`, `scripts/`, and `src/`.
2. Do not commit `node_modules`, `.DS_Store`, temporary outputs, or private test images.
3. Run:

```bash
npm install
npm run smoke
node --check scripts/run.mjs
```

4. Test with an authorized sample image:

```bash
node scripts/run.mjs remove sample.png --output sample-clean.png --json
```

5. Create a public GitHub repository and push this directory.

## License

MIT.
