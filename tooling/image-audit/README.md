# Image audit CLI

Checks a saved, rendered HTML file for responsive image, loading priority, and prewarm
mistakes in Keenpix image URLs. It reads local files only. It never fetches the page, its
images, or your project settings.

Run it from a Keenpix repository checkout with Node.js 22.18 or later after
`pnpm install`. The full guide is in `apps/docs/content/frameworks/image-audit.mdx`.

```bash
node tooling/image-audit/cli.mjs page.html [--prewarm prewarm.json] [--project project.json]
```

Run `node tooling/image-audit/cli.mjs --help` for every option.

## Regression checks with a baseline

An existing site rarely starts with zero warnings. A baseline records the findings you
accept today, so CI fails only when a page gets a problem that was not there before.

1. Accept the current findings once, and commit the baseline:

   ```bash
   node tooling/image-audit/cli.mjs dist/index.html --write-baseline image-audit-baseline.json
   ```

2. Check each build against it:

   ```bash
   node tooling/image-audit/cli.mjs dist/index.html \
     --baseline image-audit-baseline.json \
     --fail-on-new
   ```

3. After you fix a problem, or decide to accept a new one, run step 1 again and commit
   the updated baseline so it shows up in code review.

Every finding is reported as `new` or `recurring`. Accepted findings that no longer
appear are reported as `fixed`. Only new **warnings** fail the check. New info findings
are reported but do not fail it.

| Exit code | Meaning |
| --- | --- |
| `0` | Passed. Without `--fail-on-new` or `--strict`, the report can still contain warnings. |
| `1` | `--fail-on-new` found a warning that is not in the baseline, or `--strict` found any warning. |
| `2` | An argument or input file is invalid, the baseline is missing or invalid, or the audit could not finish. Nothing is written. |

`--strict` keeps its meaning: it fails on any warning, accepted or not. Use
`--fail-on-new` alone to block only regressions.

### Pages and stable identity

One baseline file holds many pages. `--write-baseline` replaces only the current page's
entry and keeps the others, so you can update pages one at a time.

A page is named by the HTML path relative to the working directory, for example
`dist/blog/index.html`. Run CI from the same directory you used to write the baseline,
or set a fixed name with `--page home`. A page that is not in the baseline has no
accepted findings, so all of its warnings are new.

A finding is matched by its code and by the image it is about: the element type, the
project ID, and the image source without its query string or fragment. Moving markup,
adding unrelated images, or rotating signed URL tokens does not make a finding new.
Changing an image's source path does: the old finding is reported as fixed and the new
one as new.

Duplicates are counted. If the baseline accepts one `missing-sizes` warning for an image
and the page now shows that image twice with the same problem, the second one is new.

### What the baseline and report contain

The baseline stores, per page, only finding codes, severities, counts, and fingerprints.
A fingerprint is the first 16 hex characters of a SHA-256 hash, so it does not contain
the source URL. Reports and the baseline never contain URLs, query values, project IDs, or HTML. Human and JSON output identify images by position and line.

With `--baseline` and `--format json`, the report adds a `baseline` object and a `status`
on each finding:

```json
{
  "version": 1,
  "summary": { "images": 2, "info": 0, "keenpixImages": 2, "warnings": 2 },
  "baseline": {
    "fixed": 0,
    "fixedIssues": [],
    "new": 1,
    "newWarnings": 1,
    "page": "dist/index.html",
    "pageInBaseline": true,
    "recurring": 1
  },
  "findings": [
    { "code": "missing-sizes", "fingerprint": "3f0c9a51d2b84e67", "status": "new", "...": "..." }
  ]
}
```

Without `--baseline`, the JSON report is unchanged except that each finding also has its
`fingerprint`.

## CI recipe

This GitHub Actions job builds a static site, then checks two pages. Adapt the build step
and page list to your project. For a server-rendered site, save the rendered HTML first,
for example with your framework's prerender output.

```yaml
image-audit:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - uses: actions/checkout@v4
      with:
        repository: <keenpix-repository>
        path: keenpix
    - uses: pnpm/action-setup@v4
    - uses: actions/setup-node@v4
      with:
        node-version: 22
    - run: pnpm install --frozen-lockfile
      working-directory: keenpix
    - run: npm ci && npm run build
    - name: Check images against the baseline
      run: |
        status=0
        for page in dist/index.html dist/blog/index.html; do
          node keenpix/tooling/image-audit/cli.mjs "$page" \
            --baseline image-audit-baseline.json \
            --fail-on-new || code=$?
          if [ "${code:-0}" -gt "$status" ]; then status=$code; fi
          code=0
        done
        exit $status
```

The loop checks every page before it fails, and keeps the highest exit code so an invalid
input (`2`) is not hidden by a regression (`1`) on another page. To keep a machine-readable
report, add `--format json > "image-audit-$(basename "$page").json"` and upload the
files as an artifact. To refresh the baseline locally, run the same loop with
`--write-baseline image-audit-baseline.json` instead of `--baseline` and `--fail-on-new`.

## Compare two Lighthouse runs

The CLI can also compare two saved Lighthouse JSON reports for one page, for example
before and after an image change. This mode does not read HTML and cannot be combined
with the HTML audit options. It reads local files only and never runs Lighthouse.
The Node.js command below works from a clean checkout without installing dependencies.

```bash
node tooling/image-audit/cli.mjs \
  --lighthouse-before before.json \
  --lighthouse-after after.json \
  --max-wasted-bytes-increase 20000 \
  --max-lcp-increase-ms 250
```

Each file can be a Lighthouse report (`lighthouse --output json`) or a PageSpeed Insights
API response, which wraps it in `lighthouseResult`. The comparison uses two values.

| Value | Source in the report |
| --- | --- |
| Image delivery estimated savings, in bytes | `image-delivery-insight`: `details.overallSavingsBytes`, or the sum of `wastedBytes` over its rows |
| Lab LCP, rounded to whole milliseconds per run | `largest-contentful-paint` → `numericValue` |

Use the same final HTTP or HTTPS URL, Lighthouse version and device (`mobile` or
`desktop`) in both reports. If either records a throttling method, the other
must record the same method. Compare mobile and desktop separately.

A value missing from a report is not treated as zero. An audit that is absent, errored,
not applicable, or has a row without a readable `wastedBytes` is reported as not
compared. It only fails the run when you set a limit for it.

Without limits, the comparison only reports. A limit is the largest increase you accept,
from 0 upward. A decrease always passes.

| Exit code | Meaning |
| --- | --- |
| `0` | Passed, or no limit was set. |
| `1` | A value grew by more than its limit. |
| `2` | An argument or file is invalid, the reports do not share a final URL, device, or throttling method, a report has a runtime error, or a limit was set for a value missing from either report. Nothing is printed to stdout. |

With `--format json`, a failed comparison might look like this.

```json
{
  "device": "mobile",
  "metrics": {
    "imageDeliveryWastedBytes": {
      "after": 130000,
      "before": 100000,
      "change": 30000,
      "maxIncrease": 20000,
      "status": "failed"
    },
    "lcpMs": {
      "after": null,
      "before": 2500,
      "change": null,
      "maxIncrease": null,
      "status": "unavailable"
    }
  },
  "version": 1
}
```

`status` is `passed`, `failed`, `not-checked` (no limit set), or `unavailable` (missing
from a report). Neither output contains the page URL, file names, or report contents.

## Limitations

- The Lighthouse comparison reads two single lab runs. Lab LCP varies between runs, and
  Lighthouse's default simulated throttling estimates it rather than measuring a real
  visit. A change between two runs does not show what caused it, so choose limits with
  room for that noise, or compare the median of several runs that you save yourself.
- Image delivery savings are Lighthouse's estimate, which can change with the Lighthouse
  version. Compare reports from the same version.
- The baseline compares findings, not measured performance. It cannot see layout,
  network timing, or images added by scripts after the HTML was saved.
- Page-level findings, such as `no-keenpix-images` or `too-many-high-priority`, have one
  fingerprint per code and page.
- Two images with the same source, element type, and problem share a fingerprint and are
  matched by count, not by position.
