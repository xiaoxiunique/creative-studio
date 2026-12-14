import type { Version } from '../../../server/types';
import { fmt } from '../meta';
import './edit-notes.css';

export function EditNotes({ version, seek }: { version: Version; seek(at: number): void }) {
  if (!version.editNotes?.length) return null;
  return <section className="edit-notes">
    <h3>剪辑说明 <small>v{version.n}</small></h3>
    {version.editNotes.map(({ at, text }, i) => at == null
      ? <p key={i}><span>全片</span>{text}</p>
      : <button type="button" key={i} onClick={() => seek(at)}><time>{fmt(at)}</time>{text}<b aria-hidden>›</b></button>)}
  </section>;
}
