import { useEffect, useRef, useState } from "react";

export type Note = { kind: "ok" | "error"; text: string } | null;
export const Notice = ({ note }: { note: Note }) => note && <p className={`note ${note.kind}`} role={note.kind === "error" ? "alert" : "status"}>{note.text}</p>;

/** The picture card of the account page. `current` is the saved picture, `initial` stands in when there is none. */
export default function ProfilePicture({ current, hasPicture, initial, onUpload, onRemove }: {
  current: string | null; hasPicture: boolean; initial: string; onUpload: (file: File) => Promise<unknown>; onRemove: () => Promise<unknown>;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  async function pick(file: File | undefined) {
    if (!file) return;
    setNote(null);
    if (!/^image\/(jpeg|png|gif)$/.test(file.type)) return setNote({ kind: "error", text: "Use a JPEG, PNG or GIF." });
    if (file.size > 1_048_576) return setNote({ kind: "error", text: "The picture must be 1 MB or smaller." });
    setBusy(true);
    try { await onUpload(file); setPreview(URL.createObjectURL(file)); setNote({ kind: "ok", text: "Picture updated." }); }
    catch (e) { setNote({ kind: "error", text: (e as Error).message }); }
    finally { setBusy(false); if (fileRef.current) fileRef.current.value = ""; }
  }
  async function remove() {
    setBusy(true); setNote(null);
    try { await onRemove(); setPreview(null); setNote({ kind: "ok", text: "Picture removed." }); }
    catch (e) { setNote({ kind: "error", text: (e as Error).message }); }
    finally { setBusy(false); }
  }
  const pic = preview ?? (hasPicture ? current : null);
  return (
    <section className="account-card">
      <h2>Profile picture</h2>
      <div className="account-pic">
        <span className="initial big" aria-hidden="true">{pic ? <img src={pic} alt="" /> : initial}</span>
        <div>
          <div className="btnline">
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/gif" hidden onChange={(e) => pick(e.target.files?.[0])} />
            <button className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>Upload new picture</button>
            {hasPicture && <button className="btn" disabled={busy} onClick={remove}>Remove</button>}
          </div>
          <p className="muted small">JPEG, PNG or GIF, up to 1 MB. It is cropped to a square.</p>
        </div>
      </div>
      <Notice note={note} />
    </section>
  );
}
