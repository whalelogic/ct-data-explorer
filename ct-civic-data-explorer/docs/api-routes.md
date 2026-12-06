# CT Civic Data Explorer: HTTP routes

**Access:** Public = no sign-in needed · Signed in = any staff or admin account · Admin = admin accounts only

**CSRF:** every POST, PUT, PATCH or DELETE request to `/api` must send the `X-CSRF-Token` header, except `login`, `token` and `set-password`, which run before anyone is signed in.

## Pages and static files

| Method | Path | Access | What it does |
| --- | --- | --- | --- |
| GET | `/` (`index.html`) | Public | Dashboard with published datasets and report tools |
| GET | `/login` | Public | Sign-in page |
| GET | `/set-password` | Public | Set a password from an invite or reset link |
| GET | `/explore` | Public | Reports saved in the guest browser or the signed-in account. Old `?dataset=` links redirect to the builder. |
| GET | `/explore/:slug.html` | Public file | Interactive report viewer (data requires sign-in); `?embed=1` hides site chrome for same-origin embedding |
| GET | `/builder` | Public | Build, preview and export reports |
| GET | `/chat` | Public | AI chat with published datasets |
| GET | `/dataset` | Public file | Dataset detail page |
| GET | `/datasets/mine` | Public file | Private datasets for the signed-in account |
| GET | `/datasets/new` | Public file | Private upload form |
| GET | `/town` | Public file | Town profile page |
| GET | `/admin` | Public file | Admin dataset list: search, sort and filter |
| GET | `/admin/datasets/new` | Public file | Add a dataset (upload page) |
| GET | `/admin/usage` | Public file | Usage dashboard (admins) |
| GET | `/users` | Public file | People: invite and manage users (admins) |
| GET | `/ai-settings` | Public file | Choose the AI provider and model (admins) |
| GET | `/js/*`, `/css/*` | Public | Front-end scripts and styles |
| GET | `/shared/*` | Public | Code shared by server and browser (formatting, theme) |
| GET | `/vendor/chart.js/*` | Public | Chart.js library |
| GET | `/healthz` | Public | Health check: `200 {"status":"ok"}`, or `503` if the database is down |

## Auth: `/api/auth`

| Method | Path | Access | What it does |
| --- | --- | --- | --- |
| POST | `/api/auth/login` | Public (rate-limited) | Sign in with email and password |
| POST | `/api/auth/logout` | Signed in | Sign out and end the session |
| GET | `/api/auth/me` | Signed in | Current user, CSRF token and enabled features |
| GET | `/api/auth/session` | Public | Current user (or `null`), a session cookie, CSRF token and enabled features |
| POST | `/api/auth/token` | Public (rate-limited) | Check an invite or reset link token |
| POST | `/api/auth/set-password` | Public (rate-limited) | Set a password using a link token |

## Towns: `/api/towns`

| Method | Path | Access | What it does |
| --- | --- | --- | --- |
| GET | `/api/towns` | Public | List towns |
| GET | `/api/towns/:id` | Public | One town's profile |

## Indicators: `/api/indicators`

| Method | Path | Access | What it does |
| --- | --- | --- | --- |
| GET | `/api/indicators` | Admin | List indicators |
| POST | `/api/indicators` | Admin | Create an indicator |

## Datasets: `/api/datasets`

Visitors can browse published datasets and their approved fields. Private versions are ready to use after upload and are available only to their uploader.

| Method | Path | Access | What it does |
| --- | --- | --- | --- |
| GET | `/api/datasets` | Public | List available datasets. Filter with `?scope=public` or sign in to use `?scope=private`. Admins also see public drafts. |
| GET | `/api/datasets/:id` | Public | Dataset overview with paged rows (`?offset=&limit=`, limit max 100) |
| GET | `/api/datasets/:id/report-options` | Public | Comparison fields and values, `defaultCompare`, approved fields and filters. Pass `?compareBy=cN` to include an available field used by a saved report. |
| GET | `/api/datasets/:id/row-label` | Signed in | Current primary field and eligible columns for a source-row dataset |
| PUT | `/api/datasets/:id/row-label` | Signed in | Choose the primary field (`{"rowLabelKey": "c3"}`) from the upload's identifier and approved source fields |
| GET | `/api/datasets/:id/presentation` | Signed in | Shared display settings, revision and editable fields, including the upload identifier |
| PUT | `/api/datasets/:id/presentation` | Signed in | Save field display names and other presentation settings with the current revision. Stale revisions return 409. |
| GET | `/api/datasets/:id/curation` | Admin | Available fields and approval status for a curated dataset |
| PUT | `/api/datasets/:id/curation` | Admin | Save `approvedFields`. Empty approval unpublishes the dataset. |
| POST | `/api/datasets/inspect` | Admin | Read an uploaded file's columns and suggest the row label column; nothing is saved |
| POST | `/api/datasets/private/inspect` | Signed in | Inspect a file before uploading it privately |
| POST | `/api/datasets` | Admin | Upload a CSV or .xlsx file as a public draft (multipart, 10 MB max) |
| POST | `/api/datasets/private` | Signed in | Upload a CSV or .xlsx file privately using the same multipart fields |
| DELETE | `/api/datasets/:id` | Owner of a private upload (CSRF) | Permanently delete the upload and its data. Returns 409 if a saved report uses it directly or in a comparison. |
| PATCH | `/api/datasets/:id` | Admin | Publish or unpublish a curated dataset (`{"isActive": true}`) |

Uploads take `file`, `name`, `source`, and `vintage`. Use `labelColumn` for the column that identifies rows, and `labelIsTown` for Connecticut geography. With default settings, the file needs a single `Town` column. Excel uploads also accept `worksheet`.

## Reports: `/api/reports`

Guests can build reports with published datasets and save them in their browser. The server-side report library requires an account. Reports that use a private dataset are visible only to their creator. Use `dataset.id` to select an exact version. For comparisons, send `comparison.groupBy` and ordered `comparison.sources` with each source's `datasetId`, `indicator`, and optional `aggregation` (`source`, `sum`, or `average`). The first source is the primary indicator. With `comparison.groupBy: 'fields'`, `comparison.matchFields` maps each dataset ID to the field used to align its rows. A field can be an available source column key such as `c2` or a geography level stored in an indicator dataset. The dataset primary fields supply the defaults.

| Method | Path | Access | What it does |
| --- | --- | --- | --- |
| POST | `/api/reports/comparison-options` | Public (CSRF) | Get available geography levels and matching fields for `{ datasetIds, matchFields? }`, including shared field values and `defaultCompare` |
| POST | `/api/reports/preview` | Public (CSRF) | Build an unsaved report for preview |
| POST | `/api/reports/pdf` | Public (CSRF) | Download an unsaved report as PDF |
| POST | `/api/reports/summary` | Public (CSRF, guest rate limit) | AI-drafted summary from public geographic indicators |
| GET | `/api/reports` | Signed in | List saved reports (`?q=` to search) |
| POST | `/api/reports` | Signed in | Save a new report |
| GET | `/api/reports/:id` | Signed in | Get a saved report (includes `slug` and `viewUrl`) |
| GET | `/api/reports/by-slug/:slug` | Signed in | A saved report and its current figures, for the viewer |
| PUT | `/api/reports/:id` | Signed in (owner only) | Update a saved report |
| POST | `/api/reports/:id/duplicate` | Signed in | Copy a report (the copy belongs to you) |
| DELETE | `/api/reports/:id` | Signed in (owner only) | Delete a report (`204`) |
| GET | `/api/reports/:id/pdf` | Signed in | Download a saved report as PDF, rebuilt from current data |

## Assistant: `/api/assistant`

Guests share a limit of 10 AI requests per network per 10 minutes across chat and report summaries. Signed-in chat allows 40 requests per account per 10 minutes.

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| POST | `/api/assistant` | Public (CSRF, rate-limited) | Send `{ messages: [{ role, content }], context?: { datasetId, requiresZdr } }`. The assistant discovers published datasets and the signed-in account’s private uploads when the Zero Data Retention provider is configured. `datasetId` gives optional page context. Returns `{ reply, proposal, citations, requiresZdr }` with `{ datasetId, selection }` in a proposal. Pass `context.requiresZdr: true` on follow-ups after an answer sets `requiresZdr`. |

Each citation identifies an accessible dataset version by `datasetId`, `name`, `vintage` and `version`. It includes a dataset `url`, recorded `source` and optional publisher `sourceUrl`. The `fields` and `locations` arrays identify the indicators and places from a data lookup when available. Use `fieldCount` and `locationCount` for totals when those arrays are shortened.

## AI settings

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/ai-settings` | Admin | Read the active provider and model and each provider's configuration status |
| PUT | `/api/ai-settings` | Admin (CSRF) | Set `{ provider, model? }`. Omit the model to use the provider default. |

## Usage analytics

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| GET | `/api/admin/usage` | Admin | Read 30-day usage totals, popular datasets and indicator selections. Private usage appears only in aggregate totals. |

## Users: `/api/users`

| Method | Path | Access | What it does |
| --- | --- | --- | --- |
| GET | `/api/users` | Admin | List users |
| POST | `/api/users` | Admin | Invite a user (returns a set-password link) |
| PATCH | `/api/users/:id` | Admin | Change a user's details, role or active status |
| POST | `/api/users/:id/password-link` | Admin | Issue a new set-password link |

## Fallbacks

| Method | Path | Result |
| --- | --- | --- |
| Any | Any other `/api/...` path | `404` JSON error (`401` first if not signed in) |
| Any | Any other non-API path | Express's default `404` page |
