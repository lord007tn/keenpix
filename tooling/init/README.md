# Keenpix init

Add an opt-in Keenpix integration to a Next.js (13 or later) or Nuxt (3 or later)
app. The tool needs Node.js 22.18 or later. It has no dependencies, makes no
network requests and needs no secrets.

```bash
# Preview. This is the default and writes nothing.
node tooling/init/cli.mjs --cwd ../my-app

# Preview the exact file.
node tooling/init/cli.mjs --cwd ../my-app \
  --project-id YOUR_PROJECT_ID --allow-host images.example.com

# Create it, or remove it again.
node tooling/init/cli.mjs apply --cwd ../my-app \
  --project-id YOUR_PROJECT_ID --allow-host images.example.com
node tooling/init/cli.mjs undo --cwd ../my-app
```

Run with `--help` for all options. In a monorepo, point `--cwd` at the app.

## What it does

`apply` creates one integration file and `.keenpix/init.json`, the record that
`undo` uses. It never edits an existing file.

| Framework | File | How an image opts in |
| --- | --- | --- |
| Next.js | `components/keenpix-image.tsx` (`.jsx` without `tsconfig.json`, under `src/` when the app is there) | Use `KeenpixImage` in place of `Image` |
| Nuxt | `providers/keenpix.ts` | Register the provider, then set `provider="keenpix"` on one `NuxtImg` |

Only absolute HTTP(S) sources on the exact `--allow-host` hostnames go through
Keenpix. All other sources, such as local files, keep the default `next/image`
behavior. In Nuxt they keep their original URL, even with `provider="keenpix"`.
Nothing changes until you complete the printed instructions.

Add the same hostnames to **Settings > Security > Allowed hosts** in Keenpix. The
full source URL is sent to Keenpix, so do not use this for sources with private
query tokens.

## Undo

Remove your imports or provider registration first. `undo` stops without changes
if the generated file was edited or is still referenced. It deletes only the
recorded file and folders that `apply` created and that are now empty. Packages
you installed stay installed.

## JSON output

`--format json` prints one object with `schemaVersion: 1`.

- `status` for `preview` and `apply`: `ready`, `needs-input`, `conflict`,
  `applied` or `already-applied`.
- `status` for `undo`: `undone`, `nothing-to-undo` or `conflict`.
- Failures have `status: "error"` and an `error` with a `code` and `message`.
- Exit codes: `0` success, `1` conflict or missing input for `apply`, `2` invalid
  usage or failure.

Image origins are reported as public hostnames only. Private hosts and IP
addresses are noted as a risk without their names.

## Limits

- Usage, origins and config settings are estimates from source text. The tool does
  not run your config or resolve variables, and a wrapped or imported config can
  hide settings.
- Links, dot directories, build output, `public/`, files over 1 MB and anything
  past 10,000 source files are not scanned.
- The generated files target managed delivery. For self-hosting or signed URLs,
  follow the framework guides in `apps/docs/content/frameworks/`.
- `undo` searches for references by path text and stops if it cannot read all
  in-scope files. Check dynamic imports yourself and run your build after undo.

## Test

```bash
node --test tooling/init/init.test.mjs
```
