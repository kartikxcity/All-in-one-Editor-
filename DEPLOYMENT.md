# Deploy All in One Editor

The Docker image runs the React editor and Django API on one domain. Gunicorn serves Django, WhiteNoise serves the Vite assets, and Ghostscript handles PDF compression. Use one running instance with a persistent disk for SQLite and private uploads.

**A new deployment starts with an empty library.** Git and Docker exclude your local database, private files and `backend/.env`. To keep an existing library, see [Moving your files](#moving-your-files) before uploading anything to the new instance.

## Deploy on Railway

1. Review the changes and push them to your GitHub repository, including both new migrations, the root `Dockerfile`, `.dockerignore` and `backend/start.py`. Check that no credentials or private files are staged.
2. In [Railway](https://railway.com/dashboard), create a project and connect the GitHub repository as a service. Keep the source at the repository root. Railway [detects the Dockerfile](https://docs.railway.com/builds/dockerfiles) and uses its start command. Leave the build, start and pre-deploy command overrides empty.
3. Attach a [persistent volume](https://docs.railway.com/volumes) to the service at exactly `/data`. Check the service and storage costs before deploying. The container waits for the volume configuration by refusing to start without it on Railway. An automatic first attempt may fail until you finish setup.
4. Under **Variables**, set the following values. Generate fresh secrets locally and save them in a password manager. Keep them out of Git, chat and the frontend.

   | Variable | Value |
   | --- | --- |
   | `DJANGO_SECRET_KEY` | Generate with `python -c "import secrets; print(secrets.token_urlsafe(64))"`. Keep this value stable across deployments. |
   | `OWNER_USERNAME` | Internal database username. Defaults to `owner`. Keep the original value for existing data. |
   | `GOOGLE_OWNER_EMAIL` | Your exact primary Gmail or Google Workspace email. Double-check it before first sign-in. |
   | `GOOGLE_CLIENT_ID` | Your Google web client ID. Complete the Google setup below once you know the domain. |

5. Under **Settings → Networking → Public Networking**, choose **Generate Domain**. Deploy the staged changes. Railway supplies [the public hostname](https://docs.railway.com/variables/reference) and the port. If you generate the domain afterward, redeploy so Django sees the hostname. For additional domains, set `DJANGO_ALLOWED_HOSTS` to a comma-separated list of bare hostnames. Use the same HTTPS origin for the UI and API.
6. Complete Google setup, sign in as the owner and upload a small test file. Restart the service and confirm the file still opens. Enable [volume backups](https://docs.railway.com/volumes) and verify you can restore them.

**Upgrading an existing installation:** Back up the database and media before deploying. Startup applies the migrations. Migration 0003 assigns existing files and folders to the original owner, disables the old password and requires fresh Google sign-in. It is a one-way migration. Remove any obsolete `OWNER_PASSWORD` setting. If the owner already linked Google, use the same Google account.

## Enable Google sign-in for the owner

1. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview), select or create a project and configure **Branding** and **Audience**. For a personal Gmail account, choose **External**. While testing, add your own Google email under **Test users** if prompted. The editor only needs basic sign-in.
2. In [Clients](https://console.cloud.google.com/auth/clients), select **Create client → Web application**. Under **Authorized JavaScript origins**, enter your actual origin, such as `https://my-editor.up.railway.app`. Omit the trailing slash and paths such as `/login`. Add each custom domain you use. For local testing, add `http://localhost` and `http://localhost:5173`, plus `http://localhost:8000` if you open the built UI through Django.
3. Copy the **client ID** ending in `.apps.googleusercontent.com` into the service variable `GOOGLE_CLIENT_ID` and redeploy. For local use, add it to `backend/.env`, run the migration and restart Django. This [Google Identity Services popup](https://developers.google.com/identity/gsi/web/guides/display-button) uses a JavaScript callback, so you can leave redirect URIs empty. No client secret is needed.
4. Set `GOOGLE_OWNER_EMAIL` to your primary address in the same environment and restart Django or redeploy. If either Google variable is missing, access stays closed.
5. Open `/login` and choose **Sign in with Google** with that account. The first successful sign-in binds the owner library to the verified Google identity. A different email cannot claim it. There is no password fallback.

Django [verifies Google's ID token](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token) for your client ID, checks the session nonce and requires a verified Gmail or Google Workspace address. Third-party addresses registered with Google without a hosted domain are excluded because Google may no longer be able to verify mailbox ownership. The email and stable Google subject must both match on subsequent sign-ins. Changing the owner email after linking will block owner login. Restore the original email if you change it accidentally.

## Approve or revoke another person

1. Sign in as the owner. Select **Manage access** in the sidebar or the person-plus button in the mobile header.
2. Enter one exact primary address and select **Approve**. Give that person the site URL yourself. No email is sent. If Google's audience settings restrict access to test users, add the person there too.
3. Each approved person gets a separate private library. The owner manages access but cannot browse others' files. File links require the file owner's session and expire automatically. This applies to local and R2 storage.
4. Select **Revoke → Confirm revocation** to block new requests and invalidate sessions. Existing files are retained. Reapproving the same address restores access for the originally linked Google account. Revocation cannot erase files already downloaded.

For an origin error, compare the exact scheme, hostname and port with [Google's setup instructions](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid). Allow time for changes to propagate.

## Test locally on Windows

Use Python 3.14 and Node 22.21 or newer. Keep an existing `backend/.env`. For a fresh checkout, copy `backend/.env.example` to `backend/.env` and set a random `DJANGO_SECRET_KEY`. Add both Google settings to the private file before signing in. Run these commands from the repository root in PowerShell.

```powershell
if (!(Test-Path backend\.venv)) { python -m venv backend\.venv }
backend\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
backend\.venv\Scripts\python.exe backend/manage.py migrate
npm --prefix frontend ci
npm --prefix frontend run build
backend\.venv\Scripts\python.exe backend/manage.py runserver
```

Open [localhost:8000](http://localhost:8000). For frontend development, run `npm --prefix frontend run dev` in another terminal and use [localhost:5173](http://localhost:5173). Use the same hostname you registered with Google.

## Moving your files

For a fresh workspace, upload or import files through the editor. To preserve the existing libraries and approvals, stop writes and back up the local SQLite database and matching private media directory together. Before using the new service, restore a consistent copy privately to `/data/db.sqlite3` and `/data/private_media/` on the mounted volume, with read/write access for the container's `editor` user. Keep the original internal owner username and Google account. Verify the restored library before removing any local copy. Never place the database or uploads under `frontend/public`.

## Other Docker hosts

Build from the repository root with `docker build -t all-in-one-editor .`. Mount a persistent volume at `/data`, pass the same secrets, set `DJANGO_ALLOWED_HOSTS` to your hostname and route HTTPS to the container's internal `PORT` (default 8000). The image trusts a reverse proxy that overwrites `X-Forwarded-Proto`. Keep the container port private. HTTPS redirects and secure cookies are enabled, and HSTS starts at one hour for the editor hostname. Review the [Django deployment checklist](https://docs.djangoproject.com/en/6.0/howto/deployment/checklist/) before changing these defaults.
