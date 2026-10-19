/** dev-only: 检查本机 opencode.db 形态(适配器开发参照,不入 npm 包)。 */
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'

const db = new DatabaseSync(homedir() + '/.local/share/opencode/opencode.db', { readOnly: true })
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
console.log('tables:', tables.map((t) => t.name).join(', '))
for (const t of ['session', 'message']) {
  try {
    const cols = db.prepare('PRAGMA table_info(' + t + ')').all()
    console.log(t, 'cols:', cols.map((c) => c.name).join(','))
    console.log(t, 'rows:', db.prepare('SELECT count(*) n FROM ' + t).get().n)
  } catch (e) {
    console.log(t, 'ERR', e.message)
  }
}
try {
  const rows = db.prepare('SELECT session_id, time_created, data FROM message ORDER BY time_created DESC LIMIT 4').all()
  for (const r of rows) console.log(r.time_created, JSON.stringify(r.data).slice(0, 400))
} catch (e) {
  console.log('sample ERR', e.message)
}
