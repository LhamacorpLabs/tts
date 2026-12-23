"""Sign-in, profile and user management. Registered only in standalone mode; in external mode auth-service does this."""
from __future__ import annotations

from typing import Callable

from fastapi import Depends, FastAPI, File, Header, HTTPException, Response, UploadFile
from pydantic import BaseModel

from .accounts import Accounts, AccountError, bearer, check_password
from .auth import User
from .images import MAX_BYTES, LocalImages

AVATAR_TYPES = ("image/jpeg", "image/png", "image/gif")


class SignIn(BaseModel):
    username: str
    password: str


class Setup(BaseModel):
    code: str
    username: str
    password: str


class ProfileUpdate(BaseModel):
    display_name: str


class PasswordChange(BaseModel):
    current_password: str
    new_password: str


class UserCreate(BaseModel):
    username: str
    password: str
    role: str = "USER"


class UserUpdate(BaseModel):
    role: str | None = None
    disabled: bool | None = None
    password: str | None = None


def profile_view(row: dict) -> dict:
    return {"id": row["id"], "username": row["username"], "displayName": row["display_name"],
            "avatarUpdatedAt": row["avatar_updated_at"]}


def user_view(row: dict) -> dict:
    return {"id": row["id"], "username": row["username"], "display_name": row["display_name"], "role": row["role"],
            "disabled": bool(row["disabled"]), "created_at": row["created_at"]}


def add_account_routes(app: FastAPI, accounts: Accounts, avatars: LocalImages,
                       get_user: Callable[..., User]) -> None:
    def require_admin(user: User = Depends(get_user)) -> User:
        if not user.is_admin:
            raise HTTPException(403, "Only admins can manage users.")
        return user

    def attempt(action):
        try:
            return action()
        except AccountError as exc:
            raise HTTPException(exc.status, str(exc))

    def mine(user: User) -> dict:
        return accounts.get(user.id)  # type: ignore[return-value]

    @app.post("/api/auth/setup", status_code=201)
    def setup(body: Setup):
        return attempt(lambda: accounts.set_up(body.code, body.username, body.password))

    @app.post("/api/auth/login")
    def login(body: SignIn):
        return attempt(lambda: accounts.sign_in(body.username, body.password))

    @app.post("/api/auth/logout", status_code=204)
    def logout(authorization: str = Header(...), _user: User = Depends(get_user)):
        accounts.sign_out(bearer(authorization))

    @app.get("/api/account")
    def account(user: User = Depends(get_user)):
        return profile_view(mine(user))

    @app.patch("/api/account")
    def update_account(body: ProfileUpdate, user: User = Depends(get_user)):
        attempt(lambda: accounts.set_display_name(user.id, body.display_name))
        return profile_view(mine(user))

    # A wrong current password is 403, not 401: a 401 would sign the person out.
    @app.post("/api/account/password", status_code=204)
    def change_password(body: PasswordChange, authorization: str = Header(...), user: User = Depends(get_user)):
        if not check_password(body.current_password, mine(user)["password_hash"]):
            raise HTTPException(403, "The current password is wrong.")
        attempt(lambda: accounts.set_password(user.id, body.new_password, keep_token=bearer(authorization)))

    # The avatar's file is named after the user's id, which is the 32 hex digits LocalImages expects.
    @app.get("/api/account/avatar")
    def avatar(user: User = Depends(get_user)):
        found = avatars.read(user.id)
        if found is None:
            raise HTTPException(404, "No picture")
        return Response(found[0], media_type=found[1], headers={"X-Content-Type-Options": "nosniff"})

    @app.put("/api/account/avatar")
    def set_avatar(file: UploadFile = File(...), user: User = Depends(get_user)):
        data = file.file.read(MAX_BYTES + 1)
        if len(data) > MAX_BYTES:
            raise HTTPException(413, "That picture is too large (maximum 1 MB).")
        if not avatars.save(user.id, data, AVATAR_TYPES):
            raise HTTPException(422, "Use a JPEG, PNG or GIF.")
        accounts.set_avatar_updated(user.id, True)
        return profile_view(mine(user))

    @app.delete("/api/account/avatar")
    def remove_avatar(user: User = Depends(get_user)):
        avatars.delete(user.id)
        accounts.set_avatar_updated(user.id, False)
        return profile_view(mine(user))

    # --- user management ------------------------------------------------------------------------------------

    @app.get("/api/admin/users")
    def list_users(_admin: User = Depends(require_admin)):
        return [user_view(row) for row in accounts.list()]

    @app.post("/api/admin/users", status_code=201)
    def create_user(body: UserCreate, _admin: User = Depends(require_admin)):
        return user_view(attempt(lambda: accounts.create(body.username, body.password, body.role)))

    @app.patch("/api/admin/users/{user_id}")
    def update_user(user_id: str, body: UserUpdate, authorization: str = Header(...),
                    admin: User = Depends(require_admin)):
        if accounts.get(user_id) is None:
            raise HTTPException(404, "User not found")
        # Nobody can lock themselves out, so there is always at least one working admin.
        if user_id == admin.id and (body.disabled or body.role not in (None, "ADMIN")):
            raise HTTPException(422, "You cannot disable or demote your own account.")

        def apply() -> None:
            if body.password is not None:
                accounts.set_password(user_id, body.password,
                                      keep_token=bearer(authorization) if user_id == admin.id else None)
            if body.role is not None:
                accounts.set_role(user_id, body.role)
            if body.disabled is not None:
                accounts.set_disabled(user_id, body.disabled)
        attempt(apply)
        return user_view(accounts.get(user_id))  # type: ignore[arg-type]
