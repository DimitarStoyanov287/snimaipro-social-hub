import { parseScriptDoc } from '../../lib/montage/scriptdoc';
import type { EditJobInput } from '../../types/db';

/** Fields stored on the job for a script: raw text, the parsed doc and the spoken lines the worker matches. */
export function scriptFields(raw: string): Pick<EditJobInput, 'script' | 'script_doc' | 'script_lines'> {
  if (!raw.trim()) return { script: null, script_doc: null, script_lines: [] };
  const doc = parseScriptDoc(raw);
  if (!doc.lines.length) return { script: raw, script_doc: null, script_lines: [] };
  return { script: raw, script_doc: doc, script_lines: doc.lines.map((l) => l.text) };
}
