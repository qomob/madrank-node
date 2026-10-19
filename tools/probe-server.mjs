/** dev-only:本地探针服务器(记录命中,可 SIGTERM 收场)。 */
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'

const hits = []
const srv = createServer((req, res) => {
  hits.push(req.method + ' ' + req.url)
  res.end(JSON.stringify({ ok: true, results: [], race: { participants: 1, me: { rank: 1, total: 10, topPct: 100 } } }))
})
srv.listen(0, '127.0.0.1', () => {
  writeFileSync('/tmp/srv-port.txt', String(srv.address().port))
})
process.on('SIGTERM', () => {
  writeFileSync('/tmp/srv-hits.txt', hits.join(String.fromCharCode(10)))
  process.exit(0)
})
setInterval(() => {}, 1000)
