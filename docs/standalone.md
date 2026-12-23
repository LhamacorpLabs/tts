# Standalone mode

One codebase and the same images, run in one of two modes chosen by `APP_MODE` on the backend. The modes are never mixed, and there is no migration between them.

| | `external` (default) | `standalone` |
| --- | --- | --- |
| Accounts | auth-service + auth-ui | local users in the backend |
| Queue | SMQ | a table in the SQLite database |
| Voice pictures, avatars | image service, auth-service | files under `DATA_DIR` |

An existing deployment does not set `APP_MODE` and behaves as before.

## Design

- The backend already takes its auth, queue and image clients as arguments to `create_app`. Standalone adds a second implementation of each with the same methods: `LocalAuth`, `DbQueue`, `LocalImages`.
- `GET /api/mode` (no login) tells the frontend which sign-in to show. A backend without it counts as `external`.
- Local accounts: passwords hashed with scrypt, random session tokens (only their hash is stored), login lockout after repeated failures, roles `USER`, `TESTER`, `MODERATOR`, `ADMIN`.
- Registration is closed. The first admin comes from `ADMIN_USERNAME` / `ADMIN_PASSWORD`; admins create the other users, reset passwords and disable accounts. Accounts are disabled rather than deleted, so their audio keeps an owner. No email server is needed.
- The account routes exist only in standalone mode.

## Steps

1. `APP_MODE` setting, SQLite queue, local voice pictures.
2. Local accounts: backend.
3. Login form, account page and user management in the frontend.
4. `docker-compose.yml` at the root, amd64 and arm64 images, docs.

## Status

All four steps are in place.

## Still open

- **License.** The repository has none, so others cannot legally use it yet. `pedalboard` is GPLv3, so AGPL-3.0 or GPL-3.0 fits.
- Fonts still load from Google Fonts in both modes.
- Possible later: OIDC sign-in.
