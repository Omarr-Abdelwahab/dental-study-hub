# Denta Help

Production-oriented online dental education platform built with TanStack Start and Supabase.

```text
dental-study-hub/
├── frontend/  Web application
└── supabase/  Database schema, policies, and transactional functions
```

## Run locally

1. Apply the migration in `supabase/migrations` to a Supabase project.
2. Copy `.env.example` to `.env.local` and configure every value.
3. Follow `supabase/README.md` to promote the first administrator.
4. Install and run the app:

```bash
npm install
npm run dev
```

## Quality checks

```bash
npm run typecheck
npm run lint
npm run build
```

The application includes email/password authentication and recovery, durable learning progress,
role-based authorization, a protected course-content model, InstaPay purchase requests, and
transactional administrator approval.

## Kinescope course content

Apply all Supabase migrations, including `202612060001_kinescope_content.sql`, before opening the
administrator video library. Configure these server-side deployment variables (never expose them as
`VITE_` values):

- `KINESCOPE_API_TOKEN` — workspace API token from Kinescope Settings → API tokens.
- `KINESCOPE_DRM_BASIC_AUTH` — optional `username:password` sent by Kinescope to the DRM callback.

The existing `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` must also be available to the
server runtime. In Kinescope, set the project authorization backend to
`https://YOUR_DOMAIN/api/kinescope/drm`, enable strict mode, and configure the same Basic credentials
if `KINESCOPE_DRM_BASIC_AUTH` is set. Add the production domain to the project's privacy-domain
allowlist. Embedding preserves Kinescope's DRM/domain controls, but embedding alone is not a guarantee
against screen recording or copying.

Administrator workflow:

1. Open **Admin → Video library** and select **Sync with Kinescope**. Optional project/folder filters
   can limit a synchronization.
2. Open a course, keep it in **Draft**, and edit its curriculum.
3. In a lesson, load PDF slides, add imported videos as standalone or within-slide items, then use the
   up/down controls to set the final sequence. Multiple assignments are saved with the course.
4. Save, preview the lesson as an administrator, then publish the course when the sequence is ready.

Videos removed upstream are marked unavailable during synchronization; course assignments are never
silently deleted. Legacy lessons without a mixed-content sequence continue using the PDF-only viewer.

### Configure the project DRM authorization backend

The guarded CLI reads `KINESCOPE_API_TOKEN` and `KINESCOPE_DRM_BASIC_AUTH` from the process or the
git-ignored `.env.local` file. Start with non-mutating commands:

```powershell
npm run kinescope:drm -- plan --site-url "https://YOUR-DOMAIN" --project-id "YOUR_PROJECT_ID"
npm run kinescope:drm -- inspect --site-url "https://YOUR-DOMAIN" --project-id "YOUR_PROJECT_ID"
npm run kinescope:drm -- test --site-url "https://YOUR-DOMAIN" --project-id "YOUR_PROJECT_ID"
```

For a positive enrollment test, temporarily add an enrolled student's current Supabase access JWT as
`KINESCOPE_DRM_TEST_TOKEN` in `.env.local`, then add `--video-id "ASSIGNED_VIDEO_ID"` to the test
command. The script never logs credentials. The live `PUT` is refused unless the positive test is
configured and `--approve` exactly matches the project ID:

```powershell
npm run kinescope:drm -- apply --site-url "https://YOUR-DOMAIN" --project-id "YOUR_PROJECT_ID" --video-id "ASSIGNED_VIDEO_ID" --approve "YOUR_PROJECT_ID"
```

Afterward, `verify` performs a read-only check of the callback URL, Basic Auth username, and strict
mode. Remove `KINESCOPE_DRM_TEST_TOKEN` from `.env.local` after verification.
